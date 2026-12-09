import { z } from 'zod';
import { PG_INT4_MAX } from '../../shared/pagination.js';
import {
  APPROVAL_DECISION_VALUES,
  MAX_APPROVAL_JOB_ID_LENGTH,
  MAX_EFFECT_SUMMARY_LENGTH,
} from '../approvals/approvals.constants.js';

const pgInt4IdSchema = z.number().int().min(1).max(PG_INT4_MAX);

export const ingestionStatusDataSchema = z.strictObject({
  source_id: pgInt4IdSchema,
  status: z.enum(['processing', 'ready', 'failed']),
  chunks: z.number().int().min(0).nullable().optional(),
  error: z.string().nullable().optional(),
});

export const approvalRequiredDataSchema = z.strictObject({
  approval_id: z.uuid(),
  tool_key: z.string().trim().min(1).max(100),
  integration_key: z.string().trim().min(1).max(50),
  params: z.record(z.string(), z.unknown()),
  effect_summary: z.string().trim().min(1).max(MAX_EFFECT_SUMMARY_LENGTH).nullable().optional(),
});

export const approvalResolvedDataSchema = z.strictObject({
  approval_id: z.uuid(),
  decision: z.enum(APPROVAL_DECISION_VALUES),
  approver_id: pgInt4IdSchema.nullable().optional(),
});

export const aiWebhookEnvelopeSchema = z.strictObject({
  event_id: z.string().trim().min(1).max(255),
  seq: z.number().int().min(0).optional(),
  ts: z.iso.datetime({ offset: true }),
  type: z.string().trim().min(1).max(100),
  workspace_id: pgInt4IdSchema,
  agent_id: pgInt4IdSchema.optional(),
  conversation_id: pgInt4IdSchema.optional(),
  job_id: z.string().trim().min(1).max(255).optional(),
  data: z.record(z.string(), z.unknown()),
});

const approvalRequiredEnvelopeFieldsSchema = z.object({
  agent_id: pgInt4IdSchema,
  conversation_id: pgInt4IdSchema,
  job_id: z.string().trim().min(1).max(MAX_APPROVAL_JOB_ID_LENGTH),
});

type IngestionStatusData = z.infer<typeof ingestionStatusDataSchema>;
type ApprovalRequiredData = z.infer<typeof approvalRequiredDataSchema>;
type ApprovalResolvedData = z.infer<typeof approvalResolvedDataSchema>;
type AiWebhookEnvelope = z.infer<typeof aiWebhookEnvelopeSchema>;

type IngestionStatusWebhookEvent = Omit<AiWebhookEnvelope, 'type' | 'data'> & {
  type: 'ingestion.status';
  data: IngestionStatusData;
};

type ApprovalRequiredWebhookEvent = Omit<
  AiWebhookEnvelope,
  'type' | 'data' | 'agent_id' | 'conversation_id' | 'job_id'
> & {
  type: 'approval.required';
  agent_id: number;
  conversation_id: number;
  job_id: string;
  data: ApprovalRequiredData;
};

type ApprovalResolvedWebhookEvent = Omit<AiWebhookEnvelope, 'type' | 'data'> & {
  type: 'approval.resolved';
  data: ApprovalResolvedData;
};

type UnknownAiWebhookEvent = Omit<AiWebhookEnvelope, 'type'> & {
  type: 'unknown';
  rawType: string;
};

export type AiWebhookEvent =
  | IngestionStatusWebhookEvent
  | ApprovalRequiredWebhookEvent
  | ApprovalResolvedWebhookEvent
  | UnknownAiWebhookEvent;

export const aiWebhookRequestSchema = aiWebhookEnvelopeSchema.transform(
  (envelope, ctx): AiWebhookEvent => {
    if (envelope.type === 'ingestion.status') {
      const parsedData = ingestionStatusDataSchema.safeParse(envelope.data);
      if (!parsedData.success) {
        forwardIssues(ctx, parsedData.error.issues, ['data']);
        return z.NEVER;
      }

      return {
        ...envelope,
        type: 'ingestion.status',
        data: parsedData.data,
      };
    }

    if (envelope.type === 'approval.required') {
      const parsedFields = approvalRequiredEnvelopeFieldsSchema.safeParse({
        agent_id: envelope.agent_id,
        conversation_id: envelope.conversation_id,
        job_id: envelope.job_id,
      });
      const parsedData = approvalRequiredDataSchema.safeParse(envelope.data);

      if (!parsedFields.success) {
        forwardIssues(ctx, parsedFields.error.issues);
      }
      if (!parsedData.success) {
        forwardIssues(ctx, parsedData.error.issues, ['data']);
      }
      if (!parsedFields.success || !parsedData.success) {
        return z.NEVER;
      }

      return {
        ...envelope,
        type: 'approval.required',
        agent_id: parsedFields.data.agent_id,
        conversation_id: parsedFields.data.conversation_id,
        job_id: parsedFields.data.job_id,
        data: parsedData.data,
      };
    }

    if (envelope.type === 'approval.resolved') {
      const parsedData = approvalResolvedDataSchema.safeParse(envelope.data);
      if (!parsedData.success) {
        forwardIssues(ctx, parsedData.error.issues, ['data']);
        return z.NEVER;
      }

      return {
        ...envelope,
        type: 'approval.resolved',
        data: parsedData.data,
      };
    }

    return {
      ...envelope,
      type: 'unknown',
      rawType: envelope.type,
    };
  },
);

function forwardIssues(
  ctx: z.RefinementCtx,
  issues: readonly z.core.$ZodIssue[],
  prefix: readonly PropertyKey[] = [],
): void {
  for (const issue of issues) {
    ctx.addIssue({
      ...issue,
      path: [...prefix, ...issue.path],
    });
  }
}
