import { getConfig } from '../../../config/env.js';
import { submitApprovalDecisionHttp } from './approvals-http-client.js';
import type {
  ApprovalDecision,
  SubmitApprovalDecisionInput,
  SubmitApprovalDecisionResult,
} from './approvals-http-client.js';
import { submitApprovalDecisionMock } from './approvals-mock-client.js';

export type { ApprovalDecision, SubmitApprovalDecisionInput, SubmitApprovalDecisionResult };

export async function submitApprovalDecision(
  input: SubmitApprovalDecisionInput,
): Promise<SubmitApprovalDecisionResult> {
  const config = getConfig();
  if (config.AI_SERVICE_MODE === 'mock') {
    return submitApprovalDecisionMock(input);
  }
  return submitApprovalDecisionHttp(input, {
    baseUrl: config.AI_SERVICE_BASE_URL,
    token: config.BACKEND_IDENTITY_TOKEN,
  });
}
