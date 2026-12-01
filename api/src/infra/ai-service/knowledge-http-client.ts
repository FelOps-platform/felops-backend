import { z } from 'zod';
import { BadGatewayError, ServiceUnavailableError } from '../../errors/app-error.js';
import type { AppError } from '../../errors/app-error.js';

export type AiKnowledgeSourceType = 'url' | 'txt' | 'pdf' | 'docx';

export interface AiServiceHttpConfig {
  baseUrl: string;
  token: string;
}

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

const HTTP_TIMEOUT_MS = 15_000;

const dispatchAcceptedResponseSchema = z.object({
  source_id: z.number().int().positive(),
  status: z.literal('processing'),
});

export async function dispatchKnowledgeSourceHttp(
  input: DispatchKnowledgeSourceInput,
  config: AiServiceHttpConfig,
): Promise<void> {
  const payload = {
    source_id: input.sourceId,
    type: input.type,
    ref: input.ref,
    name: input.name,
    ...(input.description !== null ? { description: input.description } : {}),
  };

  const response = await sendAiServiceRequest({
    config,
    path: `/workspaces/${input.workspaceId}/knowledge-sources`,
    method: 'POST',
    body: payload,
  });

  if (response.status !== 202) {
    await cancelResponseBody(response);
    throw classifyUnexpectedStatus({ operation: 'dispatch', status: response.status });
  }

  let parsedBody: unknown;
  try {
    parsedBody = await response.json();
  } catch (err) {
    if (err instanceof SyntaxError) {
      throw new BadGatewayError(
        'AI Service dispatch returned non-JSON response',
        'UPSTREAM_INVALID_RESPONSE',
        undefined,
        { cause: err },
      );
    }
    throw new ServiceUnavailableError(
      'AI Service dispatch failed while reading response',
      'UPSTREAM_UNAVAILABLE',
      [{ service: 'ai_service' }],
      { cause: err },
    );
  }

  const parsed = dispatchAcceptedResponseSchema.safeParse(parsedBody);
  if (!parsed.success || parsed.data.source_id !== input.sourceId) {
    throw new BadGatewayError('AI Service dispatch returned an invalid payload');
  }
}

export async function retryKnowledgeSourceIngestionHttp(
  input: RetryKnowledgeSourceInput,
  config: AiServiceHttpConfig,
): Promise<void> {
  const payload = input.ref !== undefined ? { ref: input.ref } : {};

  const response = await sendAiServiceRequest({
    config,
    path: `/workspaces/${input.workspaceId}/knowledge-sources/${input.sourceId}/retry`,
    method: 'POST',
    body: payload,
  });

  await cancelResponseBody(response);

  if (response.status !== 202) {
    throw classifyUnexpectedStatus({ operation: 'retry', status: response.status });
  }
}

export async function purgeKnowledgeSourceHttp(
  input: PurgeKnowledgeSourceInput,
  config: AiServiceHttpConfig,
): Promise<void> {
  const response = await sendAiServiceRequest({
    config,
    path: `/workspaces/${input.workspaceId}/knowledge-sources/${input.sourceId}`,
    method: 'DELETE',
  });

  await cancelResponseBody(response);

  // Treat 404 as already purged so deletes remain idempotent across retries.
  if (response.status === 204 || response.status === 200 || response.status === 404) {
    return;
  }

  throw classifyUnexpectedStatus({ operation: 'purge', status: response.status });
}

async function sendAiServiceRequest(input: {
  config: AiServiceHttpConfig;
  path: string;
  method: 'POST' | 'DELETE';
  body?: Record<string, unknown>;
}): Promise<Response> {
  try {
    return await fetch(`${input.config.baseUrl}${input.path}`, {
      method: input.method,
      redirect: 'manual',
      headers: {
        authorization: `Bearer ${input.config.token}`,
        ...(input.body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(input.body !== undefined ? { body: JSON.stringify(input.body) } : {}),
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
  } catch (err) {
    throw new ServiceUnavailableError(
      'AI Service request failed',
      'UPSTREAM_UNAVAILABLE',
      [{ service: 'ai_service' }],
      { cause: err },
    );
  }
}

async function cancelResponseBody(response: Response): Promise<void> {
  // Best-effort cancel so unread bodies release keep-alive sockets without masking caller errors.
  await response.body?.cancel().catch(() => undefined);
}

function classifyUnexpectedStatus(input: { operation: string; status: number }): AppError {
  if (input.status >= 500 || input.status === 429) {
    return new ServiceUnavailableError(
      `AI Service ${input.operation} failed with status ${input.status}`,
      'UPSTREAM_UNAVAILABLE',
      [{ service: 'ai_service' }],
    );
  }
  return new BadGatewayError(
    `AI Service ${input.operation} returned unexpected status ${input.status}`,
  );
}
