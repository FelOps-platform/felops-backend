import { Router } from 'express';
import { actionsRouter } from './modules/actions/actions.routes.js';
import { executionsRouter } from './modules/executions/executions.routes.js';
import { agentsRouter } from './modules/agents/agents.routes.js';
import { approvalsRouter } from './modules/approvals/approvals.routes.js';
import { authRouter } from './modules/auth/auth.routes.js';
import { knowledgeRouter } from './modules/knowledge/knowledge.routes.js';
import { workspacesRouter } from './modules/workspaces/workspaces.routes.js';

export const clientRouter = Router();

clientRouter.use('/auth', authRouter);
// Mount nested workspace sub-routers first so /workspaces' router-level authenticate runs once per request.
clientRouter.use('/workspaces/:workspaceId/actions', actionsRouter);
clientRouter.use('/workspaces/:workspaceId/executions', executionsRouter);
clientRouter.use('/workspaces/:workspaceId/agents', agentsRouter);
clientRouter.use('/workspaces/:workspaceId/approvals', approvalsRouter);
clientRouter.use('/workspaces/:workspaceId/knowledge', knowledgeRouter);
clientRouter.use('/workspaces', workspacesRouter);
