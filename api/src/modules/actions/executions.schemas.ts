import { z } from 'zod';
import { PG_INT4_MAX } from '../../shared/constants.js';
import { DEFAULT_LIMIT, DEFAULT_PAGE, MAX_LIMIT } from '../../shared/pagination.js';
import { EXECUTION_STATUS_VALUES } from './actions.constants.js';

export type ExecutionStatus = (typeof EXECUTION_STATUS_VALUES)[number];

export const listExecutionsQuerySchema = z.strictObject({
  page: z.coerce.number().int().min(1).max(PG_INT4_MAX).default(DEFAULT_PAGE),
  limit: z.coerce.number().int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT),
  status: z.enum(['', ...EXECUTION_STATUS_VALUES]).default(''),
});

export type ListExecutionsQueryInput = z.infer<typeof listExecutionsQuerySchema>;
