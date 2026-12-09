import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { validate } from '../../middleware/validate.js';
import { workspaceParamsSchema } from '../workspaces/workspaces.schemas.js';
import {
  getWorkspaceActionHandler,
  listWorkspaceActionsHandler,
  setWorkspaceActionAvailabilityHandler,
} from './actions.controller.js';
import {
  actionParamsSchema,
  listWorkspaceActionsQuerySchema,
  setActionAvailabilitySchema,
} from './actions.schemas.js';

export const actionsRouter = Router({ mergeParams: true });

actionsRouter.use(authenticate);

actionsRouter.get(
  '/',
  validate({ params: workspaceParamsSchema, query: listWorkspaceActionsQuerySchema }),
  listWorkspaceActionsHandler,
);
actionsRouter.get('/:toolKey', validate({ params: actionParamsSchema }), getWorkspaceActionHandler);
actionsRouter.put(
  '/:toolKey/availability',
  validate({ params: actionParamsSchema, body: setActionAvailabilitySchema }),
  setWorkspaceActionAvailabilityHandler,
);
