import { z } from 'zod';
import { BadGatewayError } from '../../../errors/app-error.js';
import { callAiService } from '../ai-service-http.js';
import type { AiServiceHttpConfig } from '../ai-service-http.js';

export type { AiServiceHttpConfig };

export type AiKnowledgeSourceType = 'url' | 'txt' | 'pdf' | 'docx';

export interface DispatchKnowledgeSourceInput {
  workspaceId: number;
  sourceId: number;
  type: AiKnowledgeSourceType;
  ref: string;
  name: string;
  description: string | null;
}

export interface RetryKnowledgeSourceInput {
  workspaceId: number;
  sourceId: number;
  ref?: string;
}

export interface PurgeKnowledgeSourceInput {
  workspaceId: number;
  sourceId: number;
}

const dispatchAcceptedResponseSchema = z.object({
  source_id: z.number().int().positive(),
  status: z.literal('processing'),
});

export async function dispatchKnowledgeSourceHttp(
  input: DispatchKnowledgeSourceInput,
  config: AiServiceHttpConfig,
): Promise<void> {
  const data = await callAiService({
    config,
    operation: 'dispatch',
    method: 'POST',
    path: `/workspaces/${input.workspaceId}/knowledge-sources`,
    body: {
      source_id: input.sourceId,
      type: input.type,
      ref: input.ref,
      name: input.name,
      ...(input.description !== null ? { description: input.description } : {}),
    },
    expectedStatuses: [202],
    responseSchema: dispatchAcceptedResponseSchema,
  });

  if (data.source_id !== input.sourceId) {
    throw new BadGatewayError('AI Service dispatch returned an invalid payload');
  }
}

export async function retryKnowledgeSourceIngestionHttp(
  input: RetryKnowledgeSourceInput,
  config: AiServiceHttpConfig,
): Promise<void> {
  await callAiService({
    config,
    operation: 'retry',
    method: 'POST',
    path: `/workspaces/${input.workspaceId}/knowledge-sources/${input.sourceId}/retry`,
    body: input.ref !== undefined ? { ref: input.ref } : {},
    expectedStatuses: [202],
  });
}

export async function purgeKnowledgeSourceHttp(
  input: PurgeKnowledgeSourceInput,
  config: AiServiceHttpConfig,
): Promise<void> {
  // Treat 404 as already purged so deletes remain idempotent across retries.
  await callAiService({
    config,
    operation: 'purge',
    method: 'DELETE',
    path: `/workspaces/${input.workspaceId}/knowledge-sources/${input.sourceId}`,
    expectedStatuses: [204, 200, 404],
  });
}
