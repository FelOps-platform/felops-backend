import { getDb } from '../../config/db.js';
import type { DbExecutor } from '../../config/db.js';
import { getLogger } from '../../config/logger.js';
import { ConflictError, NotFoundError } from '../../errors/app-error.js';
import { submitApprovalDecision } from '../../infra/ai-service/approvals/approvals-client.js';
import type { ApprovalDecision } from '../../infra/ai-service/approvals/approvals-client.js';
import type { SupportedLocale } from '../../shared/locale.js';
import { buildPaginationMeta } from '../../shared/pagination.js';
import type { PaginationMeta } from '../../shared/pagination.js';
import { getActionCatalog } from '../actions/action-catalog.js';
import { AGENT_RESOURCE_NAME } from '../agents/agents.constants.js';
import { findAgentById } from '../agents/agents.repository.js';
import { buildAgentConfig } from '../agents/services/agent-config.service.js';
import { assertOwnedWorkspace } from '../workspaces/workspaces.service.js';
import { APPROVAL_ERROR_CODES, APPROVAL_RESOURCE_NAME } from './approvals.constants.js';
import { renderEffectSummarySnapshot, toApprovalDto } from './approvals.mapper.js';
import type { ApprovalDto } from './approvals.mapper.js';
import {
  claimPendingApproval,
  countAgentApprovals,
  existsConversationForAgent,
  findApprovalStatus,
  findUserNameById,
  insertPendingApproval,
  listAgentApprovalsRows,
  resolvePendingApprovalFromWebhook,
  revertClaimedApprovalToPending,
} from './approvals.repository.js';
import type { ApprovalStatusFilter } from './approvals.schemas.js';

export type RecordApprovalRequiredOutcome = 'recorded' | 'missing_conversation';

export interface ListAgentApprovalsResult {
  data: ApprovalDto[];
  meta: PaginationMeta;
}

export async function recordApprovalRequired(
  input: {
    workspaceId: number;
    agentId: number;
    conversationId: number;
    jobId: string;
    approvalId: string;
    toolKey: string;
    integrationKey: string;
    params: Record<string, unknown>;
    effectSummary?: string | null;
    requestedAt?: Date;
  },
  tx: DbExecutor = getDb(),
): Promise<RecordApprovalRequiredOutcome> {
  const conversationExists = await existsConversationForAgent(
    {
      workspaceId: input.workspaceId,
      agentId: input.agentId,
      conversationId: input.conversationId,
    },
    tx,
  );
  if (!conversationExists) {
    return 'missing_conversation';
  }

  const effectSummary = renderEffectSummarySnapshot({
    entry: getActionCatalog().get(input.toolKey),
    params: input.params,
    fallbackSummary: input.effectSummary,
    toolKey: input.toolKey,
  });

  await insertPendingApproval(
    {
      id: input.approvalId,
      workspaceId: input.workspaceId,
      agentId: input.agentId,
      conversationId: input.conversationId,
      jobId: input.jobId,
      toolKey: input.toolKey,
      integrationKey: input.integrationKey,
      params: input.params,
      effectSummary,
      requestedAt: input.requestedAt,
    },
    tx,
  );

  return 'recorded';
}

export async function reconcileApprovalResolved(
  input: {
    workspaceId: number;
    approvalId: string;
    decision: ApprovalDecision;
    approverId?: number | null;
    decidedAt: Date;
  },
  tx: DbExecutor = getDb(),
): Promise<void> {
  await resolvePendingApprovalFromWebhook(
    {
      workspaceId: input.workspaceId,
      approvalId: input.approvalId,
      decision: input.decision,
      decidedBy: input.approverId ?? null,
      decidedAt: input.decidedAt,
    },
    tx,
  );
}

export async function listAgentApprovals(input: {
  userId: number;
  workspaceId: number;
  agentId: number;
  locale: SupportedLocale;
  page: number;
  limit: number;
  status: ApprovalStatusFilter | '';
}): Promise<ListAgentApprovalsResult> {
  const [, agent] = await Promise.all([
    assertOwnedWorkspace({ userId: input.userId, workspaceId: input.workspaceId }),
    findAgentById({ workspaceId: input.workspaceId, agentId: input.agentId }),
  ]);
  if (!agent) {
    throw new NotFoundError('Agent not found', 'NOT_FOUND', [{ resource: AGENT_RESOURCE_NAME }]);
  }

  const offset = (input.page - 1) * input.limit;
  const [total, rows] = await Promise.all([
    countAgentApprovals({
      workspaceId: input.workspaceId,
      agentId: input.agentId,
      status: input.status,
    }),
    listAgentApprovalsRows({
      workspaceId: input.workspaceId,
      agentId: input.agentId,
      status: input.status,
      limit: input.limit,
      offset,
    }),
  ]);

  const catalog = getActionCatalog();
  const data = rows.map((record) =>
    toApprovalDto({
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

export async function decideApproval(input: {
  userId: number;
  workspaceId: number;
  approvalId: string;
  decision: ApprovalDecision;
  note?: string;
  locale: SupportedLocale;
}): Promise<ApprovalDto> {
  const normalizedNote = input.note || null;

  await assertOwnedWorkspace({ userId: input.userId, workspaceId: input.workspaceId });

  const decidedAt = new Date();
  const claimed = await claimPendingApproval({
    workspaceId: input.workspaceId,
    approvalId: input.approvalId,
    decision: input.decision,
    decidedBy: input.userId,
    note: normalizedNote,
    decidedAt,
  });

  if (!claimed) {
    const existingStatus = await findApprovalStatus({
      workspaceId: input.workspaceId,
      approvalId: input.approvalId,
    });
    if (existingStatus === null) {
      throw new NotFoundError('Approval not found', 'NOT_FOUND', [
        { resource: APPROVAL_RESOURCE_NAME },
      ]);
    }
    throw new ConflictError(
      'Approval has already been decided',
      APPROVAL_ERROR_CODES.ALREADY_DECIDED,
    );
  }

  let decidedByName: string | null;

  try {
    const [agentConfig, resolvedName] = await Promise.all([
      buildAgentConfig({ workspaceId: input.workspaceId, agentId: claimed.agentId }),
      findUserNameById(input.userId),
    ]);
    decidedByName = resolvedName;

    await submitApprovalDecision({
      workspaceId: input.workspaceId,
      approvalId: claimed.id,
      decision: input.decision,
      approverId: input.userId,
      note: claimed.note,
      agentConfig,
    });
  } catch (err) {
    try {
      await revertClaimedApprovalToPending({
        workspaceId: input.workspaceId,
        approvalId: claimed.id,
        decision: input.decision,
        decidedAt: claimed.decidedAt ?? decidedAt,
      });
    } catch (revertErr) {
      getLogger().error(
        { err: revertErr, workspaceId: input.workspaceId, approvalId: claimed.id },
        'Failed to revert claimed approval after decision dispatch error',
      );
    }
    throw err;
  }

  return toApprovalDto({
    record: { ...claimed, decidedByName },
    entry: getActionCatalog().get(claimed.toolKey),
    locale: input.locale,
  });
}
