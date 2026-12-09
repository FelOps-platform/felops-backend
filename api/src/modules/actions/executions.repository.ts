import { and, count, desc, eq } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { getDb } from '../../config/db.js';
import type { DbExecutor } from '../../config/db.js';
import { agents } from '../../database/agents.js';
import { executions } from '../../database/conversations.js';
import type { ExecutionStatus } from './executions.schemas.js';

export type ExecutionSummaryRecord = Pick<
  typeof executions.$inferSelect,
  | 'id'
  | 'agentId'
  | 'conversationId'
  | 'integrationKey'
  | 'toolKey'
  | 'status'
  | 'errorCode'
  | 'errorMessage'
  | 'retryable'
  | 'createdAt'
  | 'finishedAt'
> & {
  agentName: (typeof agents.$inferSelect)['name'];
};

// Explicitly select safe summary fields only; never expose toolArguments, result, or idempotencyKey (ADR-0004).
const executionSummarySelect = {
  id: executions.id,
  agentId: executions.agentId,
  agentName: agents.name,
  conversationId: executions.conversationId,
  integrationKey: executions.integrationKey,
  toolKey: executions.toolKey,
  status: executions.status,
  errorCode: executions.errorCode,
  errorMessage: executions.errorMessage,
  retryable: executions.retryable,
  createdAt: executions.createdAt,
  finishedAt: executions.finishedAt,
};

export async function countExecutions(
  input: {
    workspaceId: number;
    agentId?: number;
    status: ExecutionStatus | '';
  },
  tx: DbExecutor = getDb(),
): Promise<number> {
  const [row] = await tx
    .select({ total: count(executions.id) })
    .from(executions)
    .where(buildExecutionsFilter(input));

  return Number(row?.total ?? 0);
}

export async function listExecutions(
  input: {
    workspaceId: number;
    agentId?: number;
    status: ExecutionStatus | '';
    limit: number;
    offset: number;
  },
  tx: DbExecutor = getDb(),
): Promise<ExecutionSummaryRecord[]> {
  return tx
    .select(executionSummarySelect)
    .from(executions)
    .innerJoin(agents, eq(agents.id, executions.agentId))
    .where(buildExecutionsFilter(input))
    .orderBy(desc(executions.createdAt), desc(executions.id))
    .limit(input.limit)
    .offset(input.offset);
}

function buildExecutionsFilter(input: {
  workspaceId: number;
  agentId?: number;
  status: ExecutionStatus | '';
}): SQL | undefined {
  const conditions: SQL[] = [eq(executions.workspaceId, input.workspaceId)];
  if (input.agentId !== undefined) {
    conditions.push(eq(executions.agentId, input.agentId));
  }
  if (input.status) {
    conditions.push(eq(executions.status, input.status));
  }
  return and(...conditions);
}
