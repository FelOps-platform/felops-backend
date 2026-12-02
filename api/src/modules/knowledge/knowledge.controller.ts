import type { Request, Response } from 'express';
import { getAuthUser } from '../../middleware/authenticate.js';
import { getValidated } from '../../middleware/validate.js';
import type { WorkspaceParamsInput } from '../workspaces/workspaces.schemas.js';
import type { KnowledgeSourceParamsInput, ListKnowledgeQueryInput } from './knowledge.schemas.js';
import {
  deleteKnowledgeSource,
  getKnowledgeSource,
  listKnowledgeSources,
  retryKnowledgeSource,
} from './knowledge.service.js';

export async function listKnowledgeSourcesHandler(_req: Request, res: Response): Promise<void> {
  const { userId } = getAuthUser(res);
  const { params, query } = getValidated<unknown, ListKnowledgeQueryInput, WorkspaceParamsInput>(
    res,
  );

  const result = await listKnowledgeSources({
    userId,
    workspaceId: params.workspaceId,
    page: query.page,
    limit: query.limit,
    search: query.search,
    type: query.type,
    status: query.status,
  });

  res.status(200).json(result);
}

export async function getKnowledgeSourceHandler(_req: Request, res: Response): Promise<void> {
  const { userId } = getAuthUser(res);
  const { params } = getValidated<unknown, unknown, KnowledgeSourceParamsInput>(res);

  const source = await getKnowledgeSource({
    userId,
    workspaceId: params.workspaceId,
    sourceId: params.sourceId,
  });

  res.status(200).json({ data: source });
}

export async function retryKnowledgeSourceHandler(_req: Request, res: Response): Promise<void> {
  const { userId } = getAuthUser(res);
  const { params } = getValidated<unknown, unknown, KnowledgeSourceParamsInput>(res);

  const source = await retryKnowledgeSource({
    userId,
    workspaceId: params.workspaceId,
    sourceId: params.sourceId,
  });

  res.status(202).json({ data: source });
}

export async function deleteKnowledgeSourceHandler(_req: Request, res: Response): Promise<void> {
  const { userId } = getAuthUser(res);
  const { params } = getValidated<unknown, unknown, KnowledgeSourceParamsInput>(res);

  await deleteKnowledgeSource({
    userId,
    workspaceId: params.workspaceId,
    sourceId: params.sourceId,
  });

  res.status(204).end();
}
