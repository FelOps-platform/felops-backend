import type { Request, Response } from 'express';
import { UnprocessableEntityError } from '../../errors/app-error.js';
import { getAuthUser } from '../../middleware/authenticate.js';
import { getValidated } from '../../middleware/validate.js';
import type { WorkspaceParamsInput } from '../workspaces/workspaces.schemas.js';
import type {
  CreateKnowledgeBodyInput,
  KnowledgeSourceParamsInput,
  ListKnowledgeQueryInput,
} from './knowledge.schemas.js';
import {
  deleteKnowledgeSource,
  getKnowledgeSource,
  listKnowledgeSources,
  retryKnowledgeSource,
} from './knowledge.service.js';
import { createKnowledgeSource } from './services/knowledge-create.service.js';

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

export async function createKnowledgeSourceHandler(req: Request, res: Response): Promise<void> {
  const { userId } = getAuthUser(res);
  const { params, body } = getValidated<CreateKnowledgeBodyInput, unknown, WorkspaceParamsInput>(
    res,
  );
  const uploadedFile = req.file;
  const targetUrl = body.url;
  const description = body.description || null;

  if (uploadedFile && targetUrl) {
    throw new UnprocessableEntityError(
      'Provide either a file or a url, not both',
      'VALIDATION_ERROR',
      [{ field: 'file', code: 'custom' }],
    );
  }

  if (uploadedFile) {
    if (body.type === 'url') {
      throw new UnprocessableEntityError(
        'File uploads cannot declare type url',
        'VALIDATION_ERROR',
        [{ field: 'type', code: 'invalid_value' }],
      );
    }

    const source = await createKnowledgeSource({
      kind: 'file',
      userId,
      workspaceId: params.workspaceId,
      name: body.name,
      description,
      file: {
        buffer: uploadedFile.buffer,
        originalName: uploadedFile.originalname,
      },
      declaredType: body.type,
    });
    res.status(202).json({ data: source });
    return;
  }

  if (!targetUrl) {
    throw new UnprocessableEntityError('Either a file or a url is required', 'VALIDATION_ERROR', [
      { field: 'url', code: 'custom' },
    ]);
  }

  if (body.type && body.type !== 'url') {
    throw new UnprocessableEntityError('URL sources must use type url', 'VALIDATION_ERROR', [
      { field: 'type', code: 'invalid_value' },
    ]);
  }

  const source = await createKnowledgeSource({
    kind: 'url',
    userId,
    workspaceId: params.workspaceId,
    name: body.name,
    description,
    url: targetUrl,
  });
  res.status(202).json({ data: source });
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
  res.status(204).send();
}
