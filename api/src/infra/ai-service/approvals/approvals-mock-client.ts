import { randomUUID } from 'node:crypto';
import { getLogger } from '../../../config/logger.js';
import type {
  SubmitApprovalDecisionInput,
  SubmitApprovalDecisionResult,
} from './approvals-http-client.js';

export async function submitApprovalDecisionMock(
  input: SubmitApprovalDecisionInput,
): Promise<SubmitApprovalDecisionResult> {
  const jobId = randomUUID();
  getLogger().info(
    {
      workspaceId: input.workspaceId,
      approvalId: input.approvalId,
      decision: input.decision,
      jobId,
    },
    'AI Service mock accepted approval decision',
  );
  return { jobId };
}
