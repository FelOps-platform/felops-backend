import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { validate } from '../../middleware/validate.js';
import { workspaceParamsSchema } from '../workspaces/workspaces.schemas.js';
import { conditionalKnowledgeUpload } from './knowledge-upload.middleware.js';
import {
  createKnowledgeSourceHandler,
  deleteKnowledgeSourceHandler,
  getKnowledgeSourceHandler,
  listKnowledgeSourcesHandler,
  retryKnowledgeSourceHandler,
} from './knowledge.controller.js';
import {
  createKnowledgeBodySchema,
  knowledgeSourceParamsSchema,
  listKnowledgeQuerySchema,
} from './knowledge.schemas.js';

export const knowledgeRouter = Router({ mergeParams: true });

knowledgeRouter.use(authenticate);
knowledgeRouter.get(
  '/',
  validate({ params: workspaceParamsSchema, query: listKnowledgeQuerySchema }),
  listKnowledgeSourcesHandler,
);
knowledgeRouter.post(
  '/',
  conditionalKnowledgeUpload,
  validate({ params: workspaceParamsSchema, body: createKnowledgeBodySchema }),
  createKnowledgeSourceHandler,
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
