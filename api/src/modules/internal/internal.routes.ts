import { Router } from 'express';
import { authenticateAi } from '../../middleware/authenticate-ai.js';
import { validate } from '../../middleware/validate.js';
import { workspaceParamsSchema } from '../workspaces/workspaces.schemas.js';
import { callInternalToolHandler, getInternalCatalogHandler } from './internal.controller.js';
import { callInternalToolSchema, getInternalCatalogQuerySchema } from './internal.schemas.js';

export const internalRouter = Router();

internalRouter.use(authenticateAi);

internalRouter.get(
  '/catalog',
  validate({ query: getInternalCatalogQuerySchema }),
  getInternalCatalogHandler,
);
internalRouter.post(
  '/workspaces/:workspaceId/tools/call',
  validate({ params: workspaceParamsSchema, body: callInternalToolSchema }),
  callInternalToolHandler,
);
