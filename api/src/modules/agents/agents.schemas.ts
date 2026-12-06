import { z } from 'zod';
import { PG_INT4_MAX } from '../../shared/constants.js';
import {
  DEFAULT_AGENTS_LIMIT,
  DEFAULT_AGENTS_PAGE,
  MAX_AGENT_INSTRUCTIONS_LENGTH,
  MAX_AGENT_NAME_LENGTH,
  MAX_AGENT_SEARCH_LENGTH,
  MAX_AGENTS_LIMIT,
  MAX_TOOL_KEY_LENGTH,
} from './agents.constants.js';

const coercedPositiveInt4Schema = z.coerce.number().int().positive().max(PG_INT4_MAX);
const positiveInt4Schema = z.number().int().positive().max(PG_INT4_MAX);
const agentNameSchema = z.string().trim().min(1).max(MAX_AGENT_NAME_LENGTH);
const agentInstructionsSchema = z.string().trim().min(1).max(MAX_AGENT_INSTRUCTIONS_LENGTH);
const toolKeySchema = z.string().trim().min(1).max(MAX_TOOL_KEY_LENGTH);

const agentActionAssignmentSchema = z.strictObject({
  toolKey: toolKeySchema,
  requiresApproval: z.boolean(),
});

const agentActionsInputSchema = z
  .array(agentActionAssignmentSchema)
  .refine((actions) => new Set(actions.map((action) => action.toolKey)).size === actions.length, {
    message: 'Duplicate toolKey entries are not allowed',
  });

export const agentParamsSchema = z.strictObject({
  workspaceId: coercedPositiveInt4Schema,
  agentId: coercedPositiveInt4Schema,
});

export const checkAgentNameAvailabilityQuerySchema = z.strictObject({
  name: agentNameSchema,
  exclude_agent_id: coercedPositiveInt4Schema.optional(),
});

export const listAgentsQuerySchema = z.strictObject({
  page: z.coerce.number().int().min(1).max(PG_INT4_MAX).default(DEFAULT_AGENTS_PAGE),
  limit: z.coerce.number().int().min(1).max(MAX_AGENTS_LIMIT).default(DEFAULT_AGENTS_LIMIT),
  search: z.string().trim().max(MAX_AGENT_SEARCH_LENGTH).default(''),
});

export const createAgentSchema = z.strictObject({
  name: agentNameSchema,
  instructions: agentInstructionsSchema,
  actions: agentActionsInputSchema.optional(),
  sourceIds: z.array(positiveInt4Schema).optional(),
});

export const updateAgentSchema = z
  .strictObject({
    name: agentNameSchema.optional(),
    instructions: agentInstructionsSchema.optional(),
  })
  .refine((data) => data.name !== undefined || data.instructions !== undefined, {
    message: 'At least one field must be provided',
  });

export const replaceAgentActionsSchema = z.strictObject({
  actions: agentActionsInputSchema,
});

export const replaceAgentKnowledgeSchema = z.strictObject({
  sourceIds: z.array(positiveInt4Schema),
});

export type AgentParamsInput = z.infer<typeof agentParamsSchema>;
export type CheckAgentNameAvailabilityQueryInput = z.infer<
  typeof checkAgentNameAvailabilityQuerySchema
>;
export type ListAgentsQueryInput = z.infer<typeof listAgentsQuerySchema>;
export type CreateAgentInput = z.infer<typeof createAgentSchema>;
export type UpdateAgentInput = z.infer<typeof updateAgentSchema>;
export type ReplaceAgentActionsInput = z.infer<typeof replaceAgentActionsSchema>;
export type ReplaceAgentKnowledgeInput = z.infer<typeof replaceAgentKnowledgeSchema>;
