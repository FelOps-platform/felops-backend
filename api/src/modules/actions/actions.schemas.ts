import { z } from 'zod';
import { PG_INT4_MAX } from '../../shared/constants.js';
import { DEFAULT_LIMIT, DEFAULT_PAGE, MAX_LIMIT } from '../../shared/pagination.js';
import {
  ACTION_AVAILABILITY_VALUES,
  ACTION_CATEGORY_VALUES,
  ACTION_SIDE_EFFECT_VALUES,
  MAX_ACTION_SEARCH_LENGTH,
  MAX_INTEGRATION_KEY_LENGTH,
  MAX_TOOL_KEY_LENGTH,
} from './actions.constants.js';

const coercedPositiveInt4Schema = z.coerce.number().int().positive().max(PG_INT4_MAX);
const toolKeySchema = z.string().trim().min(1).max(MAX_TOOL_KEY_LENGTH);

export const actionParamsSchema = z.strictObject({
  workspaceId: coercedPositiveInt4Schema,
  toolKey: toolKeySchema,
});

export const listWorkspaceActionsQuerySchema = z.strictObject({
  page: z.coerce.number().int().min(1).max(PG_INT4_MAX).default(DEFAULT_PAGE),
  limit: z.coerce.number().int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT),
  search: z.string().trim().max(MAX_ACTION_SEARCH_LENGTH).default(''),
  integration_key: z.string().trim().max(MAX_INTEGRATION_KEY_LENGTH).default(''),
  category: z.enum(['', ...ACTION_CATEGORY_VALUES]).default(''),
  availability: z.enum(['', ...ACTION_AVAILABILITY_VALUES]).default(''),
  side_effect: z.enum(['', ...ACTION_SIDE_EFFECT_VALUES]).default(''),
});

export const setActionAvailabilitySchema = z.strictObject({
  enabled: z.boolean(),
});

export type ActionParamsInput = z.infer<typeof actionParamsSchema>;
export type ListWorkspaceActionsQueryInput = z.infer<typeof listWorkspaceActionsQuerySchema>;
export type SetActionAvailabilityInput = z.infer<typeof setActionAvailabilitySchema>;
