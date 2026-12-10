import { getDb } from '../../../config/db.js';
import type { DbExecutor } from '../../../config/db.js';
import { NotFoundError, UnprocessableEntityError } from '../../../errors/app-error.js';
import { DEFAULT_LOCALE } from '../../../shared/locale.js';
import type { SupportedLocale } from '../../../shared/locale.js';
import {
  deriveActionAvailability,
  getActionCatalog,
  resolveActionTranslations,
} from '../../actions/action-catalog.js';
import type { ActionCatalogEntry, ActionSideEffect } from '../../actions/action-catalog.js';
import { assertOwnedWorkspace } from '../../workspaces/workspaces.service.js';
import { AGENT_RESOURCE_NAME } from '../agents.constants.js';
import { toAgentAssignedSourceDto } from '../agents.mapper.js';
import type {
  AgentActionAvailability,
  AgentAssignedActionDto,
  AgentAssignedSourceDto,
} from '../agents.mapper.js';
import {
  deleteAgentActionGrants,
  deleteAgentKnowledgeSources,
  findWorkspaceKnowledgeSourcesByIds,
  insertAgentActionGrants,
  insertAgentKnowledgeSources,
  listAgentActionGrants,
  listAgentKnowledgeSources,
  listWorkspaceActionSettings,
  listWorkspaceIntegrationStatuses,
  lockAgentById,
  updateAgentActionGrantApprovals,
} from '../agents.repository.js';
import type { AgentActionGrantRecord } from '../agents.repository.js';

export interface AssignmentValidationDetail {
  field: 'actions' | 'sourceIds';
  code: 'invalid_action' | 'invalid_source';
  params: Record<string, unknown>;
}

export interface NewActionGrant {
  toolKey: string;
  requiresApproval: boolean;
}

interface WorkspaceActionContext {
  catalog: ReadonlyMap<string, ActionCatalogEntry>;
  integrationStatusByKey: ReadonlyMap<string, 'connected' | 'invalid'>;
  actionEnabledByKey: ReadonlyMap<string, boolean>;
}

interface DerivedActionState {
  integrationKey: string | null;
  name: string | null;
  shortDescription: string | null;
  integrationName: string | null;
  sideEffect: ActionSideEffect | null;
  availability: AgentActionAvailability;
  invalidReason: 'unknown' | 'unavailable' | 'disabled' | null;
}

export async function loadAgentAssignedActions(
  input: { workspaceId: number; agentId: number; locale?: SupportedLocale },
  tx: DbExecutor = getDb(),
): Promise<AgentAssignedActionDto[]> {
  const grants = await listAgentActionGrants(input.agentId, tx);
  if (grants.length === 0) {
    return [];
  }
  const context = await loadWorkspaceActionContext(
    { workspaceId: input.workspaceId, toolKeys: grants.map((grant) => grant.toolKey) },
    tx,
  );
  return mapGrantsToDtos(grants, context, input.locale ?? DEFAULT_LOCALE);
}

export async function loadAgentAssignedSources(
  input: { workspaceId: number; agentId: number },
  tx: DbExecutor = getDb(),
): Promise<AgentAssignedSourceDto[]> {
  const rows = await listAgentKnowledgeSources(input, tx);
  return rows.map(toAgentAssignedSourceDto);
}

export async function validateNewActionGrants(
  input: { workspaceId: number; actions: NewActionGrant[] },
  tx: DbExecutor = getDb(),
): Promise<AssignmentValidationDetail[]> {
  if (input.actions.length === 0) {
    return [];
  }
  const context = await loadWorkspaceActionContext(
    { workspaceId: input.workspaceId, toolKeys: input.actions.map((action) => action.toolKey) },
    tx,
  );
  return collectNewActionValidation(input.actions, context);
}

export async function validateNewKnowledgeSources(
  input: { workspaceId: number; sourceIds: number[] },
  tx: DbExecutor = getDb(),
): Promise<AssignmentValidationDetail[]> {
  if (input.sourceIds.length === 0) {
    return [];
  }
  const rows = await findWorkspaceKnowledgeSourcesByIds(input, tx);
  const byId = new Map(rows.map((row) => [row.id, row]));
  const errors: AssignmentValidationDetail[] = [];

  for (const sourceId of input.sourceIds) {
    const source = byId.get(sourceId);
    if (!source) {
      errors.push({
        field: 'sourceIds',
        code: 'invalid_source',
        params: { sourceId, reason: 'not_found' },
      });
    } else if (source.status !== 'ready') {
      errors.push({
        field: 'sourceIds',
        code: 'invalid_source',
        params: { sourceId, reason: 'not_ready' },
      });
    }
  }

  return errors;
}

export async function replaceAgentActions(input: {
  userId: number;
  workspaceId: number;
  agentId: number;
  actions: NewActionGrant[];
  locale?: SupportedLocale;
}): Promise<AgentAssignedActionDto[]> {
  const locale = input.locale ?? DEFAULT_LOCALE;
  return getDb().transaction(async (tx) => {
    await assertLockedOwnedAgent(input, tx);

    const existingGrants = await listAgentActionGrants(input.agentId, tx);
    const existingByKey = new Map(existingGrants.map((grant) => [grant.toolKey, grant]));
    const requestedByKey = new Map(input.actions.map((action) => [action.toolKey, action]));
    const addedActions = input.actions.filter((action) => !existingByKey.has(action.toolKey));

    const allToolKeys = [...new Set([...existingByKey.keys(), ...requestedByKey.keys()])];
    const context = await loadWorkspaceActionContext(
      { workspaceId: input.workspaceId, toolKeys: allToolKeys },
      tx,
    );

    const errors = collectNewActionValidation(addedActions, context);
    if (errors.length > 0) {
      throw new UnprocessableEntityError('Invalid action assignments', 'VALIDATION_ERROR', errors);
    }

    // Only enabled grants may be unchecked or have requiresApproval updated; disabled, unavailable, and unknown grants stay locked.
    const toRemove: string[] = [];
    const toUpdate: NewActionGrant[] = [];
    for (const grant of existingGrants) {
      if (deriveActionState(grant.toolKey, context, locale).availability !== 'enabled') {
        continue;
      }
      const requested = requestedByKey.get(grant.toolKey);
      if (!requested) {
        toRemove.push(grant.toolKey);
      } else if (requested.requiresApproval !== grant.requiresApproval) {
        toUpdate.push({ toolKey: grant.toolKey, requiresApproval: requested.requiresApproval });
      }
    }

    await deleteAgentActionGrants({ agentId: input.agentId, toolKeys: toRemove }, tx);
    await updateAgentActionGrantApprovals({ agentId: input.agentId, grants: toUpdate }, tx);
    await insertAgentActionGrants({ agentId: input.agentId, grants: addedActions }, tx);

    const finalGrants = await listAgentActionGrants(input.agentId, tx);
    return mapGrantsToDtos(finalGrants, context, locale);
  });
}

export async function replaceAgentKnowledge(input: {
  userId: number;
  workspaceId: number;
  agentId: number;
  sourceIds: number[];
}): Promise<AgentAssignedSourceDto[]> {
  return getDb().transaction(async (tx) => {
    await assertLockedOwnedAgent(input, tx);

    const existingSources = await listAgentKnowledgeSources(
      { workspaceId: input.workspaceId, agentId: input.agentId },
      tx,
    );
    const requestedSet = new Set(input.sourceIds);
    const existingIds = new Set(existingSources.map((source) => source.id));
    const addedIds = [...requestedSet].filter((id) => !existingIds.has(id));

    const errors = await validateNewKnowledgeSources(
      { workspaceId: input.workspaceId, sourceIds: addedIds },
      tx,
    );
    if (errors.length > 0) {
      throw new UnprocessableEntityError(
        'Invalid knowledge source assignments',
        'VALIDATION_ERROR',
        errors,
      );
    }

    // Only ready sources may be unchecked; processing and failed assignments stay locked.
    const toRemove = existingSources
      .filter((source) => !requestedSet.has(source.id) && source.status === 'ready')
      .map((source) => source.id);

    await deleteAgentKnowledgeSources({ agentId: input.agentId, sourceIds: toRemove }, tx);
    await insertAgentKnowledgeSources({ agentId: input.agentId, sourceIds: addedIds }, tx);

    return loadAgentAssignedSources({ workspaceId: input.workspaceId, agentId: input.agentId }, tx);
  });
}

async function assertLockedOwnedAgent(
  input: { userId: number; workspaceId: number; agentId: number },
  tx: DbExecutor,
): Promise<void> {
  await assertOwnedWorkspace({ userId: input.userId, workspaceId: input.workspaceId }, tx);

  // Lock the parent agent row to serialize concurrent assignment edits.
  const exists = await lockAgentById(
    { workspaceId: input.workspaceId, agentId: input.agentId },
    tx,
  );
  if (!exists) {
    throw new NotFoundError('Agent not found', 'NOT_FOUND', [{ resource: AGENT_RESOURCE_NAME }]);
  }
}

async function loadWorkspaceActionContext(
  input: { workspaceId: number; toolKeys: string[] },
  tx: DbExecutor,
): Promise<WorkspaceActionContext> {
  const catalog = getActionCatalog();
  if (input.toolKeys.length === 0) {
    return {
      catalog,
      integrationStatusByKey: new Map(),
      actionEnabledByKey: new Map(),
    };
  }

  const integrationKeys = [
    ...new Set(
      input.toolKeys
        .map((toolKey) => catalog.get(toolKey)?.integrationKey)
        .filter((key): key is string => Boolean(key)),
    ),
  ];

  const integrationRows = await listWorkspaceIntegrationStatuses(
    { workspaceId: input.workspaceId, integrationKeys },
    tx,
  );
  const settingRows = await listWorkspaceActionSettings(
    { workspaceId: input.workspaceId, toolKeys: input.toolKeys },
    tx,
  );

  return {
    catalog,
    integrationStatusByKey: new Map(integrationRows.map((row) => [row.integrationKey, row.status])),
    actionEnabledByKey: new Map(settingRows.map((row) => [row.toolKey, row.enabled])),
  };
}

function collectNewActionValidation(
  addedActions: NewActionGrant[],
  context: WorkspaceActionContext,
): AssignmentValidationDetail[] {
  const errors: AssignmentValidationDetail[] = [];

  for (const action of addedActions) {
    const state = deriveActionState(action.toolKey, context, DEFAULT_LOCALE);
    if (state.invalidReason) {
      errors.push({
        field: 'actions',
        code: 'invalid_action',
        params: { toolKey: action.toolKey, reason: state.invalidReason },
      });
    }
  }

  return errors;
}

function deriveActionState(
  toolKey: string,
  context: WorkspaceActionContext,
  locale: SupportedLocale,
): DerivedActionState {
  const entry = context.catalog.get(toolKey);
  if (!entry) {
    return {
      integrationKey: null,
      name: null,
      shortDescription: null,
      integrationName: null,
      sideEffect: null,
      availability: 'unavailable',
      invalidReason: 'unknown',
    };
  }

  const translations = resolveActionTranslations(entry, locale);
  if (entry.deprecated) {
    return {
      integrationKey: entry.integrationKey,
      name: translations.name,
      shortDescription: translations.shortDescription,
      integrationName: entry.integrationName,
      sideEffect: entry.sideEffect,
      availability: 'unavailable',
      invalidReason: 'unavailable',
    };
  }

  const availability = deriveActionAvailability({
    integrationStatus: context.integrationStatusByKey.get(entry.integrationKey),
    workspaceSettingEnabled: context.actionEnabledByKey.get(toolKey),
  });

  return {
    integrationKey: entry.integrationKey,
    name: translations.name,
    shortDescription: translations.shortDescription,
    integrationName: entry.integrationName,
    sideEffect: entry.sideEffect,
    availability,
    invalidReason: availability === 'enabled' ? null : availability,
  };
}

function mapGrantsToDtos(
  grants: AgentActionGrantRecord[],
  context: WorkspaceActionContext,
  locale: SupportedLocale,
): AgentAssignedActionDto[] {
  return grants.map((grant) => {
    const state = deriveActionState(grant.toolKey, context, locale);
    return {
      toolKey: grant.toolKey,
      integrationKey: state.integrationKey,
      name: state.name,
      shortDescription: state.shortDescription,
      integrationName: state.integrationName,
      sideEffect: state.sideEffect,
      availability: state.availability,
      requiresApproval: grant.requiresApproval,
    };
  });
}
