import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { validate } from '../../middleware/validate.js';
import { decideApprovalHandler } from './approvals.controller.js';
import { approvalParamsSchema, decideApprovalSchema } from './approvals.schemas.js';

export const approvalsRouter = Router({ mergeParams: true });

approvalsRouter.use(authenticate);
approvalsRouter.post(
  '/:approvalId/decision',
  validate({ params: approvalParamsSchema, body: decideApprovalSchema }),
  decideApprovalHandler,
);
