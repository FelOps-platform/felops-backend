import { randomUUID } from 'node:crypto';
import { unlink } from 'node:fs/promises';
import { getLogger } from '../../../config/logger.js';
import { ConflictError } from '../../../errors/app-error.js';
import { extractPgCode, PG_ERROR_CODES } from '../../../errors/error-normalizer.js';
import { dispatchKnowledgeSource } from '../../../infra/ai-service/knowledge/knowledge-client.js';
import {
  createPresignedDownloadUrl,
  deleteObject,
  putObject,
} from '../../../infra/storage/object-storage.js';
import { assertOwnedWorkspace } from '../../workspaces/workspaces.service.js';
import { validateAndHashKnowledgeFile } from '../knowledge-file.validator.js';
import type { KnowledgeFileType } from '../knowledge-file.validator.js';
import { assertUrlReachable, normalizeAndHashUrl } from '../knowledge-url.validator.js';
import { SIGNED_DOWNLOAD_URL_TTL_SECONDS } from '../knowledge.constants.js';
import { toKnowledgeSourceSummaryDto } from '../knowledge.mapper.js';
import type { KnowledgeSourceSummaryDto } from '../knowledge.mapper.js';
import {
  deleteKnowledgeSourceById,
  findKnowledgeSourceByHash,
  insertKnowledgeSource,
} from '../knowledge.repository.js';
import type { KnowledgeSourceRecord } from '../knowledge.repository.js';

export type CreateKnowledgeSourceInput =
  | {
      kind: 'url';
      userId: number;
      workspaceId: number;
      name: string;
      description: string | null;
      url: string;
    }
  | {
      kind: 'file';
      userId: number;
      workspaceId: number;
      name: string;
      description: string | null;
      file: {
        filePath: string;
        originalName?: string;
      };
      declaredType?: KnowledgeFileType;
    };

export async function createKnowledgeSource(
  input: CreateKnowledgeSourceInput,
): Promise<KnowledgeSourceSummaryDto> {
  await assertOwnedWorkspace({ userId: input.userId, workspaceId: input.workspaceId });

  if (input.kind === 'url') {
    return createUrlKnowledgeSource(input);
  }
  return createFileKnowledgeSource(input);
}

async function createUrlKnowledgeSource(
  input: Extract<CreateKnowledgeSourceInput, { kind: 'url' }>,
): Promise<KnowledgeSourceSummaryDto> {
  const { normalizedUrl, contentHash } = normalizeAndHashUrl(input.url);

  const existing = await findKnowledgeSourceByHash({
    workspaceId: input.workspaceId,
    contentHash,
  });
  if (existing) {
    throw duplicateSourceError(existing);
  }

  await assertUrlReachable(normalizedUrl);

  let created: KnowledgeSourceRecord;
  try {
    created = await insertKnowledgeSource({
      workspaceId: input.workspaceId,
      sourceType: 'url',
      contentHash,
      name: input.name,
      description: input.description,
      url: normalizedUrl,
      fileType: null,
      storageKey: null,
      storageContentType: null,
      createdBy: input.userId,
    });
  } catch (err) {
    if (extractPgCode(err) === PG_ERROR_CODES.UNIQUE_VIOLATION) {
      throw await buildDuplicateConflictAfterRace(input.workspaceId, contentHash, err);
    }
    throw err;
  }

  try {
    await dispatchKnowledgeSource({
      workspaceId: input.workspaceId,
      sourceId: created.id,
      type: 'url',
      ref: normalizedUrl,
      name: created.name,
      description: created.description,
    });
  } catch (err) {
    await cleanupFailedCreateRow({ workspaceId: input.workspaceId, sourceId: created.id });
    throw err;
  }

  return toKnowledgeSourceSummaryDto({ ...created, assignedAgentsCount: 0 });
}

async function createFileKnowledgeSource(
  input: Extract<CreateKnowledgeSourceInput, { kind: 'file' }>,
): Promise<KnowledgeSourceSummaryDto> {
  try {
    const { fileType, contentType, contentHash } = await validateAndHashKnowledgeFile({
      filePath: input.file.filePath,
      originalName: input.file.originalName,
      declaredType: input.declaredType,
    });

    const existing = await findKnowledgeSourceByHash({
      workspaceId: input.workspaceId,
      contentHash,
    });
    if (existing) {
      throw duplicateSourceError(existing);
    }

    const storageKey = `workspaces/${input.workspaceId}/knowledge/${randomUUID()}.${fileType}`;
    await putObject({ key: storageKey, filePath: input.file.filePath });

    let created: KnowledgeSourceRecord;
    try {
      created = await insertKnowledgeSource({
        workspaceId: input.workspaceId,
        sourceType: 'file',
        contentHash,
        name: input.name,
        description: input.description,
        url: null,
        fileType,
        storageKey,
        storageContentType: contentType,
        createdBy: input.userId,
      });
    } catch (err) {
      await cleanupUploadedBlob(input.workspaceId, storageKey);
      if (extractPgCode(err) === PG_ERROR_CODES.UNIQUE_VIOLATION) {
        throw await buildDuplicateConflictAfterRace(input.workspaceId, contentHash, err);
      }
      throw err;
    }

    try {
      const signedUrl = await createPresignedDownloadUrl({
        key: storageKey,
        expiresInSeconds: SIGNED_DOWNLOAD_URL_TTL_SECONDS,
      });
      await dispatchKnowledgeSource({
        workspaceId: input.workspaceId,
        sourceId: created.id,
        type: fileType,
        ref: signedUrl,
        name: created.name,
        description: created.description,
      });
    } catch (err) {
      await cleanupFailedCreateRow({ workspaceId: input.workspaceId, sourceId: created.id });
      await cleanupUploadedBlob(input.workspaceId, storageKey);
      throw err;
    }

    return toKnowledgeSourceSummaryDto({ ...created, assignedAgentsCount: 0 });
  } finally {
    await unlink(input.file.filePath).catch(() => undefined);
  }
}

async function buildDuplicateConflictAfterRace(
  workspaceId: number,
  contentHash: string,
  cause: unknown,
): Promise<ConflictError> {
  const existing = await findKnowledgeSourceByHash({ workspaceId, contentHash });
  if (existing) {
    return duplicateSourceError(existing, cause);
  }
  return new ConflictError(
    'A knowledge source with this content already exists',
    'DUPLICATE_SOURCE',
    undefined,
    { cause },
  );
}

function duplicateSourceError(existing: KnowledgeSourceRecord, cause?: unknown): ConflictError {
  return new ConflictError(
    'A knowledge source with this content already exists',
    'DUPLICATE_SOURCE',
    [
      {
        sourceId: existing.id,
        name: existing.name,
        availability: existing.status,
      },
    ],
    cause ? { cause } : undefined,
  );
}

async function cleanupFailedCreateRow(input: {
  workspaceId: number;
  sourceId: number;
}): Promise<void> {
  try {
    await deleteKnowledgeSourceById(input);
  } catch (cleanupErr) {
    getLogger().error(
      { err: cleanupErr, workspaceId: input.workspaceId, sourceId: input.sourceId },
      'Failed to clean up knowledge source row after AI dispatch error',
    );
  }
}

async function cleanupUploadedBlob(workspaceId: number, storageKey: string): Promise<void> {
  try {
    await deleteObject({ key: storageKey });
  } catch (cleanupErr) {
    getLogger().warn(
      { err: cleanupErr, workspaceId },
      'Best-effort uploaded object cleanup failed',
    );
  }
}
