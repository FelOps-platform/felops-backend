import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { validate } from '../../middleware/validate.js';
import { workspaceParamsSchema } from '../workspaces/workspaces.schemas.js';
import {
  deleteKnowledgeSourceHandler,
  getKnowledgeSourceHandler,
  listKnowledgeSourcesHandler,
  retryKnowledgeSourceHandler,
} from './knowledge.controller.js';
import { knowledgeSourceParamsSchema, listKnowledgeQuerySchema } from './knowledge.schemas.js';

export const knowledgeRouter = Router({ mergeParams: true });

knowledgeRouter.use(authenticate);
knowledgeRouter.get(
  '/',
  validate({ params: workspaceParamsSchema, query: listKnowledgeQuerySchema }),
  listKnowledgeSourcesHandler,
);
knowledgeRouter.get(
  '/:sourceId',
  validate({ params: knowledgeSourceParamsSchema }),
  getKnowledgeSourceHandler,
);
knowledgeRouter.post(
  '/:sourceId/retry',
  validate({ params: knowledgeSourceParamsSchema }),
  retryKnowledgeSourceHandler,
);
knowledgeRouter.delete(
  '/:sourceId',
  validate({ params: knowledgeSourceParamsSchema }),
  deleteKnowledgeSourceHandler,
);
