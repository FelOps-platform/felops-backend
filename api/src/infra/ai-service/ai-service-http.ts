import type { z } from 'zod';
import { BadGatewayError, ServiceUnavailableError } from '../../errors/app-error.js';

export interface AiServiceHttpConfig {
  baseUrl: string;
  token: string;
}

export interface AiAgentConfigTool {
  tool_key: string;
  requires_approval: boolean;
}

export interface AiAgentConfig {
  catalog_version: number;
  name: string;
  instructions: {
    role: string;
    language_constraints: string;
    locale: string;
    response_format: string;
  };
  tools: AiAgentConfigTool[];
  knowledge_source_ids: number[];
}

export const AI_SERVICE_HTTP_TIMEOUT_MS = 15_000;

interface CallAiServiceBaseInput {
  config: AiServiceHttpConfig;
  operation: string;
  method: 'POST' | 'DELETE';
  path: string;
  body?: Record<string, unknown>;
  expectedStatuses: readonly number[];
}

export async function callAiService<T>(
  input: CallAiServiceBaseInput & { responseSchema: z.ZodType<T> },
): Promise<T>;
export async function callAiService(
  input: CallAiServiceBaseInput & { responseSchema?: undefined },
): Promise<void>;
export async function callAiService<T>(
  input: CallAiServiceBaseInput & { responseSchema?: z.ZodType<T> },
): Promise<T | void> {
  const url = `${input.config.baseUrl.replace(/\/+$/, '')}/${input.path.replace(/^\/+/, '')}`;

  let response: Response;
  try {
    response = await fetch(url, {
      method: input.method,
      redirect: 'manual',
      headers: {
        authorization: `Bearer ${input.config.token}`,
        ...(input.body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(input.responseSchema ? { accept: 'application/json' } : {}),
      },
      ...(input.body !== undefined ? { body: JSON.stringify(input.body) } : {}),
      signal: AbortSignal.timeout(AI_SERVICE_HTTP_TIMEOUT_MS),
    });
  } catch (err) {
    throw new ServiceUnavailableError(
      'AI Service request failed',
      'UPSTREAM_UNAVAILABLE',
      [{ service: 'ai_service' }],
      { cause: err },
    );
  }

  if (!input.expectedStatuses.includes(response.status)) {
    await cancelResponseBody(response);
    if (response.status >= 500 || response.status === 429) {
      throw new ServiceUnavailableError(
        `AI Service ${input.operation} failed with status ${response.status}`,
        'UPSTREAM_UNAVAILABLE',
        [{ service: 'ai_service' }],
      );
    }
    throw new BadGatewayError(
      `AI Service ${input.operation} returned unexpected status ${response.status}`,
    );
  }

  if (!input.responseSchema) {
    await cancelResponseBody(response);
    return;
  }

  let parsedBody: unknown;
  try {
    parsedBody = await response.json();
  } catch (err) {
    if (err instanceof SyntaxError) {
      throw new BadGatewayError(
        `AI Service ${input.operation} returned non-JSON response`,
        'UPSTREAM_INVALID_RESPONSE',
        undefined,
        { cause: err },
      );
    }
    throw new ServiceUnavailableError(
      `AI Service ${input.operation} failed while reading response`,
      'UPSTREAM_UNAVAILABLE',
      [{ service: 'ai_service' }],
      { cause: err },
    );
  }

  const parsed = input.responseSchema.safeParse(parsedBody);
  if (!parsed.success) {
    throw new BadGatewayError(
      `AI Service ${input.operation} returned an invalid payload`,
      'UPSTREAM_INVALID_RESPONSE',
      undefined,
      { cause: parsed.error },
    );
  }

  return parsed.data;
}

async function cancelResponseBody(response: Response): Promise<void> {
  // Best-effort cancel so unread bodies release keep-alive sockets without masking caller errors.
  await response.body?.cancel().catch(() => undefined);
}
