import { z } from 'zod';
import { DEFAULT_LIMIT, DEFAULT_PAGE, MAX_LIMIT, PG_INT4_MAX } from '../../shared/pagination.js';
import {
  KNOWLEDGE_AVAILABILITIES,
  KNOWLEDGE_SOURCE_TYPES,
  MAX_KNOWLEDGE_DESCRIPTION_LENGTH,
  MAX_KNOWLEDGE_NAME_LENGTH,
  MAX_KNOWLEDGE_SEARCH_LENGTH,
  MAX_KNOWLEDGE_URL_LENGTH,
} from './knowledge.constants.js';

const coercedPositiveInt4Schema = z.coerce.number().int().positive().max(PG_INT4_MAX);

const emptyStringToUndefined = (value: unknown): unknown => (value === '' ? undefined : value);

export const knowledgeSourceParamsSchema = z.strictObject({
  workspaceId: coercedPositiveInt4Schema,
  sourceId: coercedPositiveInt4Schema,
});

export const listKnowledgeQuerySchema = z.strictObject({
  page: z.preprocess(
    emptyStringToUndefined,
    z.coerce.number().int().min(1).max(PG_INT4_MAX).default(DEFAULT_PAGE),
  ),
  limit: z.preprocess(
    emptyStringToUndefined,
    z.coerce.number().int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT),
  ),
  search: z.preprocess(
    emptyStringToUndefined,
    z.string().trim().max(MAX_KNOWLEDGE_SEARCH_LENGTH).optional(),
  ),
  type: z.preprocess(emptyStringToUndefined, z.enum(KNOWLEDGE_SOURCE_TYPES).optional()),
  status: z.preprocess(emptyStringToUndefined, z.enum(KNOWLEDGE_AVAILABILITIES).optional()),
});

export const createKnowledgeBodySchema = z.strictObject({
  name: z.string().trim().min(1).max(MAX_KNOWLEDGE_NAME_LENGTH),
  description: z.preprocess(
    emptyStringToUndefined,
    z.string().trim().max(MAX_KNOWLEDGE_DESCRIPTION_LENGTH).optional(),
  ),
  url: z.preprocess(
    emptyStringToUndefined,
    z.string().trim().min(1).max(MAX_KNOWLEDGE_URL_LENGTH).optional(),
  ),
  type: z.preprocess(emptyStringToUndefined, z.enum(KNOWLEDGE_SOURCE_TYPES).optional()),
});

export const createKnowledgeUrlSchema = z.strictObject({
  name: z.string().trim().min(1).max(MAX_KNOWLEDGE_NAME_LENGTH),
  description: z.string().trim().max(MAX_KNOWLEDGE_DESCRIPTION_LENGTH).optional(),
  url: z.string().trim().min(1).max(MAX_KNOWLEDGE_URL_LENGTH),
  type: z.literal('url').optional(),
});

export type KnowledgeSourceParamsInput = z.infer<typeof knowledgeSourceParamsSchema>;
export type ListKnowledgeQueryInput = z.infer<typeof listKnowledgeQuerySchema>;
export type CreateKnowledgeBodyInput = z.infer<typeof createKnowledgeBodySchema>;
