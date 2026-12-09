import { z } from 'zod';
import { PG_INT4_MAX } from '../../shared/constants.js';
import { MAX_INTEGRATION_KEY_LENGTH, MAX_TOOL_KEY_LENGTH } from '../actions/actions.constants.js';
import { MAX_IDEMPOTENCY_KEY_LENGTH } from './internal.constants.js';

const positiveInt4Schema = z.number().int().min(1).max(PG_INT4_MAX);

export const getInternalCatalogQuerySchema = z.strictObject({
  full: z.enum(['true', 'false']).default('false'),
});

export const callInternalToolSchema = z.strictObject({
  agentId: positiveInt4Schema,
  conversationId: positiveInt4Schema,
  integrationKey: z.string().trim().min(1).max(MAX_INTEGRATION_KEY_LENGTH),
  toolKey: z.string().trim().min(1).max(MAX_TOOL_KEY_LENGTH),
  arguments: z.record(z.string(), z.unknown()),
  idempotencyKey: z.string().trim().min(1).max(MAX_IDEMPOTENCY_KEY_LENGTH),
});

export type GetInternalCatalogQueryInput = z.infer<typeof getInternalCatalogQuerySchema>;
export type CallInternalToolInput = z.infer<typeof callInternalToolSchema>;
