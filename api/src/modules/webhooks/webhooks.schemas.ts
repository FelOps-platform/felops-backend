import { z } from 'zod';
import { PG_INT4_MAX } from '../../shared/pagination.js';

const pgInt4IdSchema = z.number().int().min(1).max(PG_INT4_MAX);

export const ingestionStatusDataSchema = z.strictObject({
  source_id: pgInt4IdSchema,
  status: z.enum(['processing', 'ready', 'failed']),
  chunks: z.number().int().min(0).nullable().optional(),
  error: z.string().nullable().optional(),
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

type IngestionStatusData = z.infer<typeof ingestionStatusDataSchema>;
type AiWebhookEnvelope = z.infer<typeof aiWebhookEnvelopeSchema>;

type IngestionStatusWebhookEvent = Omit<AiWebhookEnvelope, 'type' | 'data'> & {
  kind: 'ingestion.status';
  type: 'ingestion.status';
  data: IngestionStatusData;
};

type UnknownAiWebhookEvent = Omit<AiWebhookEnvelope, 'data'> & {
  kind: 'unknown';
  data: Record<string, unknown>;
};

export type AiWebhookEvent = IngestionStatusWebhookEvent | UnknownAiWebhookEvent;

export const aiWebhookRequestSchema = aiWebhookEnvelopeSchema.transform(
  (envelope, ctx): AiWebhookEvent => {
    if (envelope.type === 'ingestion.status') {
      const parsedData = ingestionStatusDataSchema.safeParse(envelope.data);
      if (!parsedData.success) {
        for (const issue of parsedData.error.issues) {
          ctx.addIssue({
            ...issue,
            path: ['data', ...issue.path],
          });
        }
        return z.NEVER;
      }

      return {
        ...envelope,
        kind: 'ingestion.status',
        type: 'ingestion.status',
        data: parsedData.data,
      };
    }

    return {
      ...envelope,
      kind: 'unknown',
    };
  },
);
