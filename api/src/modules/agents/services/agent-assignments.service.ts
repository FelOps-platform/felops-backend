import { getDb } from '../../../config/db.js';
import type { DbExecutor } from '../../../config/db.js';
import { NotFoundError, UnprocessableEntityError } from '../../../errors/app-error.js';
import { getActionCatalog } from '../../actions/action-catalog.js';
import type { ActionCatalogEntry } from '../../actions/action-catalog.js';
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
} from '../agents.repository.js';
import type { AgentActionGrantRecord } from '../agents.repository.js';

export interface AssignmentValidationDetail {
  field: 'toolKeys' | 'sourceIds';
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
  availability: AgentActionAvailability;
  invalidReason: 'unknown' | 'unavailable' | 'disabled' | null;
}

export async function loadAgentAssignedActions(
  input: { workspaceId: number; agentId: number },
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
  return mapGrantsToDtos(grants, context);
}

export async function loadAgentAssignedSources(
  input: { workspaceId: number; agentId: number },
  tx: DbExecutor = getDb(),
): Promise<AgentAssignedSourceDto[]> {
  const rows = await listAgentKnowledgeSources(input, tx);
  return rows.map(toAgentAssignedSourceDto);
}

export async function validateNewActionGrants(
  input: { workspaceId: number; toolKeys: string[] },
  tx: DbExecutor = getDb(),
): Promise<{ grants: NewActionGrant[]; errors: AssignmentValidationDetail[] }> {
  if (input.toolKeys.length === 0) {
    return { grants: [], errors: [] };
  }
  const context = await loadWorkspaceActionContext(input, tx);
  return collectNewActionValidation(input.toolKeys, context);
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
  toolKeys: string[];
}): Promise<AgentAssignedActionDto[]> {
  return getDb().transaction(async (tx) => {
    await assertOwnedWorkspace({ userId: input.userId, workspaceId: input.workspaceId }, tx);

    // Lock the parent agent row to serialize concurrent assignment edits.
    const exists = await lockAgentById(
      { workspaceId: input.workspaceId, agentId: input.agentId },
      tx,
    );
    if (!exists) {
      throw new NotFoundError('Agent not found', 'NOT_FOUND', [{ resource: AGENT_RESOURCE_NAME }]);
    }

    const existingGrants = await listAgentActionGrants(input.agentId, tx);
    const requestedSet = new Set(input.toolKeys);
    const existingKeys = new Set(existingGrants.map((grant) => grant.toolKey));
    const addedKeys = [...requestedSet].filter((toolKey) => !existingKeys.has(toolKey));

    const allToolKeys = [...new Set([...existingKeys, ...addedKeys])];
    const context = await loadWorkspaceActionContext(
      { workspaceId: input.workspaceId, toolKeys: allToolKeys },
      tx,
    );

    const { grants: grantsToInsert, errors } = collectNewActionValidation(addedKeys, context);
    if (errors.length > 0) {
      throw new UnprocessableEntityError('Invalid action assignments', 'VALIDATION_ERROR', errors);
    }

    // Only enabled grants may be unchecked; disabled, unavailable, and unknown grants stay locked.
    const toRemove = existingGrants
      .filter(
        (grant) =>
          !requestedSet.has(grant.toolKey) &&
          deriveActionState(grant.toolKey, context).availability === 'enabled',
      )
      .map((grant) => grant.toolKey);

    await deleteAgentActionGrants({ agentId: input.agentId, toolKeys: toRemove }, tx);
    await insertAgentActionGrants({ agentId: input.agentId, grants: grantsToInsert }, tx);

    const finalGrants = await listAgentActionGrants(input.agentId, tx);
    return mapGrantsToDtos(finalGrants, context);
  });
}

export async function replaceAgentKnowledge(input: {
  userId: number;
  workspaceId: number;
  agentId: number;
  sourceIds: number[];
}): Promise<AgentAssignedSourceDto[]> {
  return getDb().transaction(async (tx) => {
    await assertOwnedWorkspace({ userId: input.userId, workspaceId: input.workspaceId }, tx);

    // Lock the parent agent row to serialize concurrent assignment edits.
    const exists = await lockAgentById(
      { workspaceId: input.workspaceId, agentId: input.agentId },
      tx,
    );
    if (!exists) {
      throw new NotFoundError('Agent not found', 'NOT_FOUND', [{ resource: AGENT_RESOURCE_NAME }]);
    }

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
  addedToolKeys: string[],
  context: WorkspaceActionContext,
): { grants: NewActionGrant[]; errors: AssignmentValidationDetail[] } {
  const grants: NewActionGrant[] = [];
  const errors: AssignmentValidationDetail[] = [];

  for (const toolKey of addedToolKeys) {
    const state = deriveActionState(toolKey, context);
    const catalogEntry = context.catalog.get(toolKey);
    if (state.invalidReason || !catalogEntry) {
      errors.push({
        field: 'toolKeys',
        code: 'invalid_action',
        params: { toolKey, reason: state.invalidReason ?? 'unknown' },
      });
      continue;
    }
    grants.push({
      toolKey,
      requiresApproval: catalogEntry.defaultRequiresApproval,
    });
  }

  return { grants, errors };
}

function deriveActionState(toolKey: string, context: WorkspaceActionContext): DerivedActionState {
  const entry = context.catalog.get(toolKey);
  if (!entry) {
    return { integrationKey: null, availability: 'unavailable', invalidReason: 'unknown' };
  }

  // Connection health takes precedence over workspace disable overrides (ADR-0009).
  if (context.integrationStatusByKey.get(entry.integrationKey) !== 'connected') {
    return {
      integrationKey: entry.integrationKey,
      availability: 'unavailable',
      invalidReason: 'unavailable',
    };
  }

  if (context.actionEnabledByKey.get(toolKey) === false) {
    return {
      integrationKey: entry.integrationKey,
      availability: 'disabled',
      invalidReason: 'disabled',
    };
  }

  return {
    integrationKey: entry.integrationKey,
    availability: 'enabled',
    invalidReason: null,
  };
}

function mapGrantsToDtos(
  grants: AgentActionGrantRecord[],
  context: WorkspaceActionContext,
): AgentAssignedActionDto[] {
  return grants.map((grant) => {
    const state = deriveActionState(grant.toolKey, context);
    return {
      toolKey: grant.toolKey,
      integrationKey: state.integrationKey,
      availability: state.availability,
      requiresApproval: grant.requiresApproval,
    };
  });
}
