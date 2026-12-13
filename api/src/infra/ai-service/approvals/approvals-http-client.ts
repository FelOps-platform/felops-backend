import { z } from 'zod';
import { callAiService } from '../ai-service-http.js';
import type { AiAgentConfig, AiServiceHttpConfig } from '../ai-service-http.js';

export type ApprovalDecision = 'approved' | 'rejected';

export interface SubmitApprovalDecisionInput {
  workspaceId: number;
  approvalId: string;
  decision: ApprovalDecision;
  approverId: number;
  note: string | null;
  agentConfig: AiAgentConfig;
}

export interface SubmitApprovalDecisionResult {
  jobId: string;
}

const approvalDecisionAcceptedResponseSchema = z.object({
  job_id: z.string().trim().min(1).max(255),
});

export async function submitApprovalDecisionHttp(
  input: SubmitApprovalDecisionInput,
  config: AiServiceHttpConfig,
): Promise<SubmitApprovalDecisionResult> {
  const data = await callAiService({
    config,
    operation: 'approval decision',
    method: 'POST',
    path: `/workspaces/${input.workspaceId}/approvals/${encodeURIComponent(input.approvalId)}/decision`,
    body: {
      decision: input.decision,
      approver_id: input.approverId,
      ...(input.note !== null ? { note: input.note } : {}),
      agent_config: input.agentConfig,
    },
    expectedStatuses: [202],
    responseSchema: approvalDecisionAcceptedResponseSchema,
  });

  return { jobId: data.job_id };
}
