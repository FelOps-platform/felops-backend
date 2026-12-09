import type { Request, Response } from 'express';
import { getAuthUser } from '../../middleware/authenticate.js';
import { getValidated } from '../../middleware/validate.js';
import { resolveLocale } from '../../shared/locale.js';
import type { AgentParamsInput } from '../agents/agents.schemas.js';
import type { WorkspaceParamsInput } from '../workspaces/workspaces.schemas.js';
import type { ListExecutionsQueryInput } from './executions.schemas.js';
import { listAgentExecutions, listWorkspaceExecutions } from './executions.service.js';

export async function listWorkspaceExecutionsHandler(req: Request, res: Response): Promise<void> {
  const { userId } = getAuthUser(res);
  const { params, query } = getValidated<unknown, ListExecutionsQueryInput, WorkspaceParamsInput>(
    res,
  );
  const locale = resolveLocale(req.header('accept-language'));

  const result = await listWorkspaceExecutions({
    userId,
    workspaceId: params.workspaceId,
    locale,
    page: query.page,
    limit: query.limit,
    status: query.status,
  });

  res.status(200).json(result);
}

export async function listAgentExecutionsHandler(req: Request, res: Response): Promise<void> {
  const { userId } = getAuthUser(res);
  const { params, query } = getValidated<unknown, ListExecutionsQueryInput, AgentParamsInput>(res);
  const locale = resolveLocale(req.header('accept-language'));

  const result = await listAgentExecutions({
    userId,
    workspaceId: params.workspaceId,
    agentId: params.agentId,
    locale,
    page: query.page,
    limit: query.limit,
    status: query.status,
  });

  res.status(200).json(result);
}
