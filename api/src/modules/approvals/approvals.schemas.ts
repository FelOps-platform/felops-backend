import { z } from 'zod';
import { PG_INT4_MAX } from '../../shared/constants.js';
import { DEFAULT_LIMIT, DEFAULT_PAGE, MAX_LIMIT } from '../../shared/pagination.js';
import {
  APPROVAL_DECISION_VALUES,
  APPROVAL_STATUS_FILTER_VALUES,
  MAX_APPROVAL_NOTE_LENGTH,
} from './approvals.constants.js';

const coercedPositiveInt4Schema = z.coerce.number().int().positive().max(PG_INT4_MAX);

export type ApprovalStatusFilter = (typeof APPROVAL_STATUS_FILTER_VALUES)[number];

export const approvalParamsSchema = z.strictObject({
  workspaceId: coercedPositiveInt4Schema,
  approvalId: z.uuid(),
});

export const listAgentApprovalsQuerySchema = z.strictObject({
  page: z.coerce.number().int().min(1).max(PG_INT4_MAX).default(DEFAULT_PAGE),
  limit: z.coerce.number().int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT),
  status: z.enum(['', ...APPROVAL_STATUS_FILTER_VALUES]).default(''),
});

export const decideApprovalSchema = z.strictObject({
  decision: z.enum(APPROVAL_DECISION_VALUES),
  note: z.string().trim().max(MAX_APPROVAL_NOTE_LENGTH).optional(),
});

export type ApprovalParamsInput = z.infer<typeof approvalParamsSchema>;
export type ListAgentApprovalsQueryInput = z.infer<typeof listAgentApprovalsQuerySchema>;
export type DecideApprovalInput = z.infer<typeof decideApprovalSchema>;
