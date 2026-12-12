import { z } from 'zod';
import type { ActionCatalogEntry } from '../actions/action-catalog.js';
import {
  INTERNAL_EXECUTION_ERROR_CODES,
  INTERNAL_EXECUTION_ERROR_MESSAGES,
  INTERNAL_SIDE_EFFECT_MAP,
} from './internal.constants.js';
import type { ExecutionRecord } from './internal.repository.js';

export type InternalToolSideEffect =
  (typeof INTERNAL_SIDE_EFFECT_MAP)[keyof typeof INTERNAL_SIDE_EFFECT_MAP];

export interface InternalCatalogToolDto {
  tool_key: string;
  integration_key: string;
  description: string;
  input_schema: Record<string, unknown>;
  side_effect: InternalToolSideEffect;
  version: number;
  deprecated: boolean;
}

export interface InternalCatalogResponseDto {
  catalog_version: number;
  tools: InternalCatalogToolDto[];
}

export interface InternalToolExecutionErrorDto {
  code: string;
  message: string;
  retryable: boolean;
}

export type InternalExecutionDto =
  | { id: number; status: 'running' }
  | { id: number; status: 'succeeded'; result: Record<string, unknown> }
  | { id: number; status: 'failed'; error: InternalToolExecutionErrorDto };

export function toInternalCatalogToolDto(entry: ActionCatalogEntry): InternalCatalogToolDto {
  return {
    tool_key: entry.toolKey,
    integration_key: entry.integrationKey,
    description: entry.llmDescription,
    input_schema: toCleanJsonSchema(entry.inputSchema),
    side_effect: INTERNAL_SIDE_EFFECT_MAP[entry.sideEffect],
    version: entry.version,
    deprecated: entry.deprecated,
  };
}

export function toStoredInternalExecutionDto(record: ExecutionRecord): InternalExecutionDto {
  if (record.status === 'running') {
    return { id: record.id, status: 'running' };
  }
  if (record.status === 'succeeded') {
    return { id: record.id, status: 'succeeded', result: record.result ?? {} };
  }
  return {
    id: record.id,
    status: 'failed',
    error: {
      code: record.errorCode ?? INTERNAL_EXECUTION_ERROR_CODES.INTERNAL_ERROR,
      message: record.errorMessage ?? INTERNAL_EXECUTION_ERROR_MESSAGES.DEFAULT_FAILURE,
      retryable: record.retryable ?? false,
    },
  };
}

function toCleanJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const jsonSchema = z.toJSONSchema(schema) as Record<string, unknown>;
  delete jsonSchema.$schema;
  return jsonSchema;
}
