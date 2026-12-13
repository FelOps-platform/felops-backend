import { NotFoundError } from '../../errors/app-error.js';
import type { SupportedLocale } from '../../shared/locale.js';
import { buildPaginationMeta } from '../../shared/pagination.js';
import type { PaginationMeta } from '../../shared/pagination.js';
import { findAgentById } from '../agents/agents.repository.js';
import { assertOwnedWorkspace } from '../workspaces/workspaces.service.js';
import { getActionCatalog } from '../actions/action-catalog.js';
import { toExecutionSummaryDto } from './executions.mapper.js';
import type { ExecutionSummaryDto } from './executions.mapper.js';
import { countExecutions, listExecutions } from './executions.repository.js';
import type { ExecutionStatus } from './executions.schemas.js';

export interface ListExecutionsResult {
  data: ExecutionSummaryDto[];
  meta: PaginationMeta;
}

export async function listWorkspaceExecutions(input: {
  userId: number;
  workspaceId: number;
  locale: SupportedLocale;
  page: number;
  limit: number;
  status: ExecutionStatus | '';
}): Promise<ListExecutionsResult> {
  await assertOwnedWorkspace({ userId: input.userId, workspaceId: input.workspaceId });

  return fetchPaginatedExecutions({
    workspaceId: input.workspaceId,
    locale: input.locale,
    page: input.page,
    limit: input.limit,
    status: input.status,
  });
}

export async function listAgentExecutions(input: {
  userId: number;
  workspaceId: number;
  agentId: number;
  locale: SupportedLocale;
  page: number;
  limit: number;
  status: ExecutionStatus | '';
}): Promise<ListExecutionsResult> {
  const [, agent] = await Promise.all([
    assertOwnedWorkspace({ userId: input.userId, workspaceId: input.workspaceId }),
    findAgentById({ workspaceId: input.workspaceId, agentId: input.agentId }),
  ]);
  if (!agent) {
    throw new NotFoundError('Agent not found', 'NOT_FOUND', [{ resource: 'agent' }]);
  }

  return fetchPaginatedExecutions({
    workspaceId: input.workspaceId,
    agentId: input.agentId,
    locale: input.locale,
    page: input.page,
    limit: input.limit,
    status: input.status,
  });
}

async function fetchPaginatedExecutions(input: {
  workspaceId: number;
  agentId?: number;
  locale: SupportedLocale;
  page: number;
  limit: number;
  status: ExecutionStatus | '';
}): Promise<ListExecutionsResult> {
  const offset = (input.page - 1) * input.limit;
  const [total, rows] = await Promise.all([
    countExecutions({
      workspaceId: input.workspaceId,
      agentId: input.agentId,
      status: input.status,
    }),
    listExecutions({
      workspaceId: input.workspaceId,
      agentId: input.agentId,
      status: input.status,
      limit: input.limit,
      offset,
    }),
  ]);

  const catalog = getActionCatalog();
  const data = rows.map((record) =>
    toExecutionSummaryDto({
      record,
      entry: catalog.get(record.toolKey),
      locale: input.locale,
    }),
  );

  return {
    data,
    meta: buildPaginationMeta({ page: input.page, limit: input.limit, total }),
  };
}
