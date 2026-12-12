import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { validate } from '../../middleware/validate.js';
import { listAgentExecutionsHandler } from '../executions/executions.controller.js';
import { listExecutionsQuerySchema } from '../executions/executions.schemas.js';
import { listAgentApprovalsHandler } from '../approvals/approvals.controller.js';
import { listAgentApprovalsQuerySchema } from '../approvals/approvals.schemas.js';
import { workspaceParamsSchema } from '../workspaces/workspaces.schemas.js';
import {
  checkAgentNameAvailabilityHandler,
  createAgentHandler,
  deleteAgentHandler,
  getAgentByIdHandler,
  listAgentsHandler,
  replaceAgentActionsHandler,
  replaceAgentKnowledgeHandler,
  updateAgentHandler,
} from './agents.controller.js';
import {
  agentParamsSchema,
  checkAgentNameAvailabilityQuerySchema,
  createAgentSchema,
  listAgentsQuerySchema,
  replaceAgentActionsSchema,
  replaceAgentKnowledgeSchema,
  updateAgentSchema,
} from './agents.schemas.js';

export const agentsRouter = Router({ mergeParams: true });

agentsRouter.use(authenticate);
agentsRouter.get(
  '/',
  validate({ params: workspaceParamsSchema, query: listAgentsQuerySchema }),
  listAgentsHandler,
);
agentsRouter.post(
  '/',
  validate({ params: workspaceParamsSchema, body: createAgentSchema }),
  createAgentHandler,
);
agentsRouter.get(
  '/name-availability',
  validate({ params: workspaceParamsSchema, query: checkAgentNameAvailabilityQuerySchema }),
  checkAgentNameAvailabilityHandler,
);
agentsRouter.get('/:agentId', validate({ params: agentParamsSchema }), getAgentByIdHandler);
agentsRouter.patch(
  '/:agentId',
  validate({ params: agentParamsSchema, body: updateAgentSchema }),
  updateAgentHandler,
);
agentsRouter.get(
  '/:agentId/executions',
  validate({ params: agentParamsSchema, query: listExecutionsQuerySchema }),
  listAgentExecutionsHandler,
);
agentsRouter.get(
  '/:agentId/approvals',
  validate({ params: agentParamsSchema, query: listAgentApprovalsQuerySchema }),
  listAgentApprovalsHandler,
);
agentsRouter.put(
  '/:agentId/actions',
  validate({ params: agentParamsSchema, body: replaceAgentActionsSchema }),
  replaceAgentActionsHandler,
);
agentsRouter.put(
  '/:agentId/knowledge',
  validate({ params: agentParamsSchema, body: replaceAgentKnowledgeSchema }),
  replaceAgentKnowledgeHandler,
);
agentsRouter.delete('/:agentId', validate({ params: agentParamsSchema }), deleteAgentHandler);
