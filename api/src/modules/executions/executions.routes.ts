import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { validate } from '../../middleware/validate.js';
import { workspaceParamsSchema } from '../workspaces/workspaces.schemas.js';
import { listWorkspaceExecutionsHandler } from './executions.controller.js';
import { listExecutionsQuerySchema } from './executions.schemas.js';

export const executionsRouter = Router({ mergeParams: true });

executionsRouter.use(authenticate);

executionsRouter.get(
  '/',
  validate({ params: workspaceParamsSchema, query: listExecutionsQuerySchema }),
  listWorkspaceExecutionsHandler,
);
