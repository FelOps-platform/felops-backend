import { getDb } from '../../config/db.js';
import type { DbExecutor } from '../../config/db.js';
import { ConflictError, NotFoundError, UnprocessableEntityError } from '../../errors/app-error.js';
import { extractPgCode, PG_ERROR_CODES } from '../../errors/error-normalizer.js';
import type { SupportedLocale } from '../../shared/locale.js';
import { assertOwnedWorkspace } from '../workspaces/workspaces.service.js';
import { AGENT_ERROR_CODES, AGENT_RESOURCE_NAME } from './agents.constants.js';
import { toAgentDetailDto, toAgentSummaryDto } from './agents.mapper.js';
import type {
  AgentAssignedActionDto,
  AgentAssignedSourceDto,
  AgentDetailDto,
  AgentSummaryDto,
  PaginationMetaDto,
} from './agents.mapper.js';
import {
  countAgentsByWorkspace,
  deleteAgentById,
  existsAgentWithName,
  findAgentById,
  insertAgent,
  insertAgentActionGrants,
  insertAgentKnowledgeSources,
  listAgentsByWorkspace,
  updateAgentById,
} from './agents.repository.js';
import {
  loadAgentAssignedActions,
  loadAgentAssignedSources,
  validateNewActionGrants,
  validateNewKnowledgeSources,
} from './services/agent-assignments.service.js';
import type { NewActionGrant } from './services/agent-assignments.service.js';

export interface ListAgentsResult {
  data: AgentSummaryDto[];
  meta: PaginationMetaDto;
}

export interface AgentNameAvailabilityResult {
  available: boolean;
}

export async function checkAgentNameAvailability(input: {
  userId: number;
  workspaceId: number;
  name: string;
  excludeAgentId?: number;
}): Promise<AgentNameAvailabilityResult> {
  const [, isTaken] = await Promise.all([
    assertOwnedWorkspace({ userId: input.userId, workspaceId: input.workspaceId }),
    existsAgentWithName({
      workspaceId: input.workspaceId,
      name: input.name,
      excludeAgentId: input.excludeAgentId,
    }),
  ]);

  return { available: !isTaken };
}

export async function listAgents(input: {
  userId: number;
  workspaceId: number;
  page: number;
  limit: number;
  search: string;
}): Promise<ListAgentsResult> {
  await assertOwnedWorkspace({ userId: input.userId, workspaceId: input.workspaceId });

  const offset = (input.page - 1) * input.limit;
  const [total, rows] = await Promise.all([
    countAgentsByWorkspace({
      workspaceId: input.workspaceId,
      search: input.search,
    }),
    listAgentsByWorkspace({
      workspaceId: input.workspaceId,
      search: input.search,
      limit: input.limit,
      offset,
    }),
  ]);
  const totalPages = total === 0 ? 0 : Math.ceil(total / input.limit);

  return {
    data: rows.map(toAgentSummaryDto),
    meta: {
      page: input.page,
      limit: input.limit,
      total,
      totalPages,
    },
  };
}

export async function createAgent(input: {
  userId: number;
  workspaceId: number;
  name: string;
  instructions: string;
  actions?: NewActionGrant[];
  sourceIds?: number[];
  locale?: SupportedLocale;
}): Promise<AgentDetailDto> {
  const initialActions = input.actions ?? [];
  const uniqueSourceIds = [...new Set(input.sourceIds ?? [])];

  try {
    return await getDb().transaction(async (tx) => {
      await assertOwnedWorkspace({ userId: input.userId, workspaceId: input.workspaceId }, tx);

      await validateInitialAssignments(
        { workspaceId: input.workspaceId, actions: initialActions, sourceIds: uniqueSourceIds },
        tx,
      );

      const created = await insertAgent(
        { workspaceId: input.workspaceId, name: input.name, instructions: input.instructions },
        tx,
      );

      await insertAgentActionGrants({ agentId: created.id, grants: initialActions }, tx);
      await insertAgentKnowledgeSources({ agentId: created.id, sourceIds: uniqueSourceIds }, tx);

      const { assignedActions, assignedSources } = await loadCreatedAgentAssignments(
        {
          workspaceId: input.workspaceId,
          agentId: created.id,
          hasActions: initialActions.length > 0,
          hasSources: uniqueSourceIds.length > 0,
          locale: input.locale,
        },
        tx,
      );

      return toAgentDetailDto({ agent: created, assignedActions, assignedSources });
    });
  } catch (err) {
    rethrowDuplicateNameError(err);
  }
}

export async function getAgent(input: {
  userId: number;
  workspaceId: number;
  agentId: number;
  locale?: SupportedLocale;
}): Promise<AgentDetailDto> {
  const [, agent] = await Promise.all([
    assertOwnedWorkspace({ userId: input.userId, workspaceId: input.workspaceId }),
    findAgentById({
      workspaceId: input.workspaceId,
      agentId: input.agentId,
    }),
  ]);
  if (!agent) {
    throw createAgentNotFoundError();
  }

  const [assignedActions, assignedSources] = await Promise.all([
    loadAgentAssignedActions({
      workspaceId: input.workspaceId,
      agentId: agent.id,
      locale: input.locale,
    }),
    loadAgentAssignedSources({ workspaceId: input.workspaceId, agentId: agent.id }),
  ]);

  return toAgentDetailDto({ agent, assignedActions, assignedSources });
}

export async function updateAgent(input: {
  userId: number;
  workspaceId: number;
  agentId: number;
  name?: string;
  instructions?: string;
}): Promise<void> {
  await assertOwnedWorkspace({ userId: input.userId, workspaceId: input.workspaceId });

  try {
    const isUpdated = await updateAgentById({
      workspaceId: input.workspaceId,
      agentId: input.agentId,
      name: input.name,
      instructions: input.instructions,
    });
    if (!isUpdated) {
      throw createAgentNotFoundError();
    }
  } catch (err) {
    rethrowDuplicateNameError(err);
  }
}

export async function deleteAgent(input: {
  userId: number;
  workspaceId: number;
  agentId: number;
}): Promise<void> {
  await assertOwnedWorkspace({ userId: input.userId, workspaceId: input.workspaceId });

  const isDeleted = await deleteAgentById({
    workspaceId: input.workspaceId,
    agentId: input.agentId,
  });
  if (!isDeleted) {
    throw createAgentNotFoundError();
  }
}

async function validateInitialAssignments(
  input: { workspaceId: number; actions: NewActionGrant[]; sourceIds: number[] },
  tx: DbExecutor,
): Promise<void> {
  const actionErrors = await validateNewActionGrants(
    { workspaceId: input.workspaceId, actions: input.actions },
    tx,
  );
  const sourceErrors = await validateNewKnowledgeSources(
    { workspaceId: input.workspaceId, sourceIds: input.sourceIds },
    tx,
  );
  const validationErrors = [...actionErrors, ...sourceErrors];
  if (validationErrors.length > 0) {
    throw new UnprocessableEntityError(
      'Invalid initial agent assignments',
      'VALIDATION_ERROR',
      validationErrors,
    );
  }
}

async function loadCreatedAgentAssignments(
  input: {
    workspaceId: number;
    agentId: number;
    hasActions: boolean;
    hasSources: boolean;
    locale?: SupportedLocale;
  },
  tx: DbExecutor,
): Promise<{
  assignedActions: AgentAssignedActionDto[];
  assignedSources: AgentAssignedSourceDto[];
}> {
  const assignedActions = input.hasActions
    ? await loadAgentAssignedActions(
        { workspaceId: input.workspaceId, agentId: input.agentId, locale: input.locale },
        tx,
      )
    : [];
  const assignedSources = input.hasSources
    ? await loadAgentAssignedSources({ workspaceId: input.workspaceId, agentId: input.agentId }, tx)
    : [];
  return { assignedActions, assignedSources };
}

function createAgentNotFoundError(): NotFoundError {
  return new NotFoundError('Agent not found', 'NOT_FOUND', [{ resource: AGENT_RESOURCE_NAME }]);
}

function rethrowDuplicateNameError(err: unknown): never {
  if (extractPgCode(err) === PG_ERROR_CODES.UNIQUE_VIOLATION) {
    throw new ConflictError(
      'An agent with this name already exists in this workspace',
      AGENT_ERROR_CODES.DUPLICATE_NAME,
      undefined,
      { cause: err },
    );
  }
  throw err;
}
