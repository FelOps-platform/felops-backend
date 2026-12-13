import type { Request, Response } from 'express';
import { getAuthUser } from '../../middleware/authenticate.js';
import { getValidated } from '../../middleware/validate.js';
import { resolveLocale } from '../../shared/locale.js';
import type { AgentParamsInput } from '../agents/agents.schemas.js';
import type {
  ApprovalParamsInput,
  DecideApprovalInput,
  ListAgentApprovalsQueryInput,
} from './approvals.schemas.js';
import { decideApproval, listAgentApprovals } from './approvals.service.js';

export async function listAgentApprovalsHandler(req: Request, res: Response): Promise<void> {
  const { userId } = getAuthUser(res);
  const { params, query } = getValidated<unknown, ListAgentApprovalsQueryInput, AgentParamsInput>(
    res,
  );
  const locale = resolveLocale(req.header('accept-language'));

  const result = await listAgentApprovals({
    userId,
    workspaceId: params.workspaceId,
    agentId: params.agentId,
    locale,
    page: query.page,
    limit: query.limit,
    status: query.status,
  });

  res.status(200).json(result);
}

export async function decideApprovalHandler(req: Request, res: Response): Promise<void> {
  const { userId } = getAuthUser(res);
  const { params, body } = getValidated<DecideApprovalInput, unknown, ApprovalParamsInput>(res);
  const locale = resolveLocale(req.header('accept-language'));

  const approval = await decideApproval({
    userId,
    workspaceId: params.workspaceId,
    approvalId: params.approvalId,
    decision: body.decision,
    note: body.note,
    locale,
  });

  res.status(202).json({ data: approval });
}
