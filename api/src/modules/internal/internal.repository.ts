import { and, eq, ne } from 'drizzle-orm';
import { getDb } from '../../config/db.js';
import type { DbExecutor } from '../../config/db.js';
import { agents, agentsActions } from '../../database/agents.js';
import { conversations, executions } from '../../database/conversations.js';
import { workspaces } from '../../database/workspaces.js';

export type ExecutionRecord = typeof executions.$inferSelect;

export interface ToolCallTenancyRecord {
  workspaceId: number;
  agentId: number | null;
  conversationId: number | null;
}

export async function findToolCallTenancy(
  input: { workspaceId: number; agentId: number; conversationId: number },
  tx: DbExecutor = getDb(),
): Promise<ToolCallTenancyRecord | null> {
  const [row] = await tx
    .select({
      workspaceId: workspaces.id,
      agentId: agents.id,
      conversationId: conversations.id,
    })
    .from(workspaces)
    .leftJoin(agents, and(eq(agents.id, input.agentId), eq(agents.workspaceId, workspaces.id)))
    .leftJoin(
      conversations,
      and(
        eq(conversations.id, input.conversationId),
        eq(conversations.workspaceId, workspaces.id),
        eq(conversations.agentId, agents.id),
      ),
    )
    .where(eq(workspaces.id, input.workspaceId))
    .limit(1);

  return row ?? null;
}

export async function hasAgentActionGrant(
  input: { agentId: number; toolKey: string },
  tx: DbExecutor = getDb(),
): Promise<boolean> {
  const rows = await tx
    .select({ toolKey: agentsActions.toolKey })
    .from(agentsActions)
    .where(and(eq(agentsActions.agentId, input.agentId), eq(agentsActions.toolKey, input.toolKey)))
    .limit(1);

  return rows.length > 0;
}

export async function insertRunningExecution(
  input: {
    workspaceId: number;
    agentId: number;
    conversationId: number;
    integrationKey: string;
    toolKey: string;
    toolArguments: Record<string, unknown>;
    idempotencyKey: string;
  },
  tx: DbExecutor = getDb(),
): Promise<ExecutionRecord | null> {
  const [row] = await tx
    .insert(executions)
    .values({
      workspaceId: input.workspaceId,
      agentId: input.agentId,
      conversationId: input.conversationId,
      integrationKey: input.integrationKey,
      toolKey: input.toolKey,
      toolArguments: input.toolArguments,
      idempotencyKey: input.idempotencyKey,
      status: 'running',
    })
    .onConflictDoNothing({
      target: [executions.workspaceId, executions.idempotencyKey],
    })
    .returning();

  return row ?? null;
}

export async function findExecutionByIdempotencyKey(
  input: { workspaceId: number; idempotencyKey: string },
  tx: DbExecutor = getDb(),
): Promise<ExecutionRecord | null> {
  const [row] = await tx
    .select()
    .from(executions)
    .where(
      and(
        eq(executions.workspaceId, input.workspaceId),
        eq(executions.idempotencyKey, input.idempotencyKey),
      ),
    )
    .limit(1);

  return row ?? null;
}

export async function resetTerminalExecutionToRunning(
  input: {
    workspaceId: number;
    executionId: number;
    toolArguments: Record<string, unknown>;
  },
  tx: DbExecutor = getDb(),
): Promise<ExecutionRecord | null> {
  const [row] = await tx
    .update(executions)
    .set({
      status: 'running',
      toolArguments: input.toolArguments,
      result: null,
      errorCode: null,
      errorMessage: null,
      retryable: null,
      finishedAt: null,
      createdAt: new Date(),
    })
    .where(
      and(
        eq(executions.id, input.executionId),
        eq(executions.workspaceId, input.workspaceId),
        ne(executions.status, 'running'),
      ),
    )
    .returning();

  return row ?? null;
}

export async function markExecutionSucceeded(
  input: {
    workspaceId: number;
    executionId: number;
    result: Record<string, unknown>;
    finishedAt: Date;
  },
  tx: DbExecutor = getDb(),
): Promise<void> {
  await tx
    .update(executions)
    .set({
      status: 'succeeded',
      result: input.result,
      errorCode: null,
      errorMessage: null,
      retryable: null,
      finishedAt: input.finishedAt,
    })
    .where(
      and(eq(executions.id, input.executionId), eq(executions.workspaceId, input.workspaceId)),
    );
}

export async function markExecutionFailed(
  input: {
    workspaceId: number;
    executionId: number;
    errorCode: string;
    errorMessage: string;
    retryable: boolean;
    finishedAt: Date;
  },
  tx: DbExecutor = getDb(),
): Promise<void> {
  await tx
    .update(executions)
    .set({
      status: 'failed',
      result: null,
      errorCode: input.errorCode,
      errorMessage: input.errorMessage,
      retryable: input.retryable,
      finishedAt: input.finishedAt,
    })
    .where(
      and(eq(executions.id, input.executionId), eq(executions.workspaceId, input.workspaceId)),
    );
}
