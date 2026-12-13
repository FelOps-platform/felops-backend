import { and, count, desc, eq, inArray, sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { getDb } from '../../config/db.js';
import type { DbExecutor } from '../../config/db.js';
import { users } from '../../database/auth.js';
import { approvals, conversations } from '../../database/conversations.js';
import type { ApprovalDecision } from '../../infra/ai-service/approvals/approvals-client.js';
import type { LocalizedRecord } from '../../shared/locale.js';
import { APPROVAL_DECISION_VALUES } from './approvals.constants.js';
import type { ApprovalStatusFilter } from './approvals.schemas.js';

export type ApprovalRecord = typeof approvals.$inferSelect;
export type ApprovalWithDeciderRecord = ApprovalRecord & { decidedByName: string | null };

export interface InsertPendingApprovalInput {
  id: string;
  workspaceId: number;
  agentId: number;
  conversationId: number;
  jobId: string;
  toolKey: string;
  integrationKey: string;
  params: Record<string, unknown>;
  effectSummary: LocalizedRecord<string>;
  requestedAt?: Date;
}

const approvalWithDeciderSelect = {
  id: approvals.id,
  workspaceId: approvals.workspaceId,
  agentId: approvals.agentId,
  conversationId: approvals.conversationId,
  jobId: approvals.jobId,
  toolKey: approvals.toolKey,
  integrationKey: approvals.integrationKey,
  params: approvals.params,
  effectSummary: approvals.effectSummary,
  status: approvals.status,
  decidedBy: approvals.decidedBy,
  note: approvals.note,
  requestedAt: approvals.requestedAt,
  decidedAt: approvals.decidedAt,
  decidedByName: users.name,
};

export async function existsConversationForAgent(
  input: { workspaceId: number; agentId: number; conversationId: number },
  tx: DbExecutor = getDb(),
): Promise<boolean> {
  const rows = await tx
    .select({ id: conversations.id })
    .from(conversations)
    .where(
      and(
        eq(conversations.id, input.conversationId),
        eq(conversations.workspaceId, input.workspaceId),
        eq(conversations.agentId, input.agentId),
      ),
    )
    .limit(1);

  return rows.length > 0;
}

export async function insertPendingApproval(
  input: InsertPendingApprovalInput,
  tx: DbExecutor = getDb(),
): Promise<boolean> {
  const rows = await tx
    .insert(approvals)
    .values({
      id: input.id,
      workspaceId: input.workspaceId,
      agentId: input.agentId,
      conversationId: input.conversationId,
      jobId: input.jobId,
      toolKey: input.toolKey,
      integrationKey: input.integrationKey,
      params: input.params,
      effectSummary: input.effectSummary,
      ...(input.requestedAt ? { requestedAt: input.requestedAt } : {}),
    })
    .onConflictDoNothing({ target: approvals.id })
    .returning({ id: approvals.id });

  return rows.length > 0;
}

export async function findUserNameById(
  userId: number,
  tx: DbExecutor = getDb(),
): Promise<string | null> {
  const [row] = await tx
    .select({ name: users.name })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  return row?.name ?? null;
}

export async function resolvePendingApprovalFromWebhook(
  input: {
    workspaceId: number;
    approvalId: string;
    decision: ApprovalDecision;
    decidedBy: number | null;
    decidedAt: Date;
  },
  tx: DbExecutor = getDb(),
): Promise<boolean> {
  const rows = await tx
    .update(approvals)
    .set({
      status: input.decision,
      // Resolve decidedBy inline so already-decided rows incur zero extra user lookup round-trips and deleted users safely become null.
      decidedBy:
        input.decidedBy !== null
          ? sql<
              number | null
            >`(SELECT ${users.id} FROM ${users} WHERE ${users.id} = ${input.decidedBy})`
          : null,
      decidedAt: input.decidedAt,
    })
    .where(
      and(
        eq(approvals.id, input.approvalId),
        eq(approvals.workspaceId, input.workspaceId),
        eq(approvals.status, 'pending'),
      ),
    )
    .returning({ id: approvals.id });

  return rows.length > 0;
}

export async function countAgentApprovals(
  input: { workspaceId: number; agentId: number; status: ApprovalStatusFilter | '' },
  tx: DbExecutor = getDb(),
): Promise<number> {
  const [row] = await tx
    .select({ total: count(approvals.id) })
    .from(approvals)
    .where(buildAgentApprovalsFilter(input));

  return Number(row?.total ?? 0);
}

export async function listAgentApprovalsRows(
  input: {
    workspaceId: number;
    agentId: number;
    status: ApprovalStatusFilter | '';
    limit: number;
    offset: number;
  },
  tx: DbExecutor = getDb(),
): Promise<ApprovalWithDeciderRecord[]> {
  const isDecidedQueue =
    input.status === 'decided' || input.status === 'approved' || input.status === 'rejected';

  const query = tx
    .select(approvalWithDeciderSelect)
    .from(approvals)
    .leftJoin(users, eq(users.id, approvals.decidedBy))
    .where(buildAgentApprovalsFilter(input));

  const ordered = isDecidedQueue
    ? query.orderBy(desc(approvals.decidedAt), desc(approvals.requestedAt), desc(approvals.id))
    : query.orderBy(desc(approvals.requestedAt), desc(approvals.id));

  return ordered.limit(input.limit).offset(input.offset);
}

export async function claimPendingApproval(
  input: {
    workspaceId: number;
    approvalId: string;
    decision: ApprovalDecision;
    decidedBy: number;
    note: string | null;
    decidedAt: Date;
  },
  tx: DbExecutor = getDb(),
): Promise<ApprovalRecord | null> {
  const [row] = await tx
    .update(approvals)
    .set({
      status: input.decision,
      decidedBy: input.decidedBy,
      note: input.note,
      decidedAt: input.decidedAt,
    })
    .where(
      and(
        eq(approvals.id, input.approvalId),
        eq(approvals.workspaceId, input.workspaceId),
        eq(approvals.status, 'pending'),
      ),
    )
    .returning();

  return row ?? null;
}

export async function findApprovalStatus(
  input: { workspaceId: number; approvalId: string },
  tx: DbExecutor = getDb(),
): Promise<ApprovalRecord['status'] | null> {
  const [row] = await tx
    .select({ status: approvals.status })
    .from(approvals)
    .where(and(eq(approvals.id, input.approvalId), eq(approvals.workspaceId, input.workspaceId)))
    .limit(1);

  return row?.status ?? null;
}

export async function revertClaimedApprovalToPending(
  input: {
    workspaceId: number;
    approvalId: string;
    decision: ApprovalDecision;
    decidedAt: Date;
  },
  tx: DbExecutor = getDb(),
): Promise<void> {
  await tx
    .update(approvals)
    .set({
      status: 'pending',
      decidedBy: null,
      note: null,
      decidedAt: null,
    })
    .where(
      and(
        eq(approvals.id, input.approvalId),
        eq(approvals.workspaceId, input.workspaceId),
        eq(approvals.status, input.decision),
        eq(approvals.decidedAt, input.decidedAt),
      ),
    );
}

function buildAgentApprovalsFilter(input: {
  workspaceId: number;
  agentId: number;
  status: ApprovalStatusFilter | '';
}): SQL | undefined {
  const conditions: SQL[] = [
    eq(approvals.workspaceId, input.workspaceId),
    eq(approvals.agentId, input.agentId),
  ];

  if (input.status === 'decided') {
    conditions.push(inArray(approvals.status, APPROVAL_DECISION_VALUES));
  } else if (input.status) {
    conditions.push(eq(approvals.status, input.status));
  }

  return and(...conditions);
}
