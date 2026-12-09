import type { Request, Response } from 'express';
import { getValidated } from '../../middleware/validate.js';
import type { WorkspaceParamsInput } from '../workspaces/workspaces.schemas.js';
import { getInternalCatalog } from './internal-catalog.service.js';
import { callInternalTool } from './internal-tool-call.service.js';
import type { CallInternalToolInput, GetInternalCatalogQueryInput } from './internal.schemas.js';

export async function getInternalCatalogHandler(_req: Request, res: Response): Promise<void> {
  const { query } = getValidated<unknown, GetInternalCatalogQueryInput>(res);
  const catalog = getInternalCatalog({ includeDeprecated: query.full === 'true' });

  res.status(200).json(catalog);
}

export async function callInternalToolHandler(_req: Request, res: Response): Promise<void> {
  const { params, body } = getValidated<CallInternalToolInput, unknown, WorkspaceParamsInput>(res);

  const execution = await callInternalTool({
    workspaceId: params.workspaceId,
    agentId: body.agentId,
    conversationId: body.conversationId,
    integrationKey: body.integrationKey,
    toolKey: body.toolKey,
    arguments: body.arguments,
    idempotencyKey: body.idempotencyKey,
  });

  const statusCode = execution.status === 'running' ? 202 : 200;
  res.status(statusCode).json({ data: { execution } });
}
