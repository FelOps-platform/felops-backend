import { getDb } from '../../config/db.js';
import type { DbExecutor } from '../../config/db.js';
import { getLogger } from '../../config/logger.js';
import { ConflictError, NotFoundError } from '../../errors/app-error.js';
import {
  purgeKnowledgeSource,
  retryKnowledgeSourceIngestion,
} from '../../infra/ai-service/knowledge/knowledge-client.js';
import { createPresignedDownloadUrl, deleteObject } from '../../infra/storage/object-storage.js';
import { buildPaginationMeta } from '../../shared/pagination.js';
import type { PaginationMeta } from '../../shared/pagination.js';
import { assertOwnedWorkspace } from '../workspaces/workspaces.service.js';
import {
  KNOWLEDGE_RESOURCE_NAME,
  MAX_ERROR_MESSAGE_LENGTH,
  SIGNED_DOWNLOAD_URL_TTL_SECONDS,
} from './knowledge.constants.js';
import { toKnowledgeSourceDetailDto, toKnowledgeSourceSummaryDto } from './knowledge.mapper.js';
import type {
  KnowledgeSourceDetailDto,
  KnowledgeSourceSummaryDto,
  KnowledgeSourceType,
} from './knowledge.mapper.js';
import {
  countAssignedAgentsForSource,
  countKnowledgeSourcesByWorkspace,
  deleteKnowledgeSourceById,
  findKnowledgeSourceById,
  listAssignedAgentsForSource,
  listKnowledgeSourcesByWorkspace,
  lockKnowledgeSourceById,
  markKnowledgeSourceProcessing,
  restoreFailedKnowledgeSource,
  updateKnowledgeSourceIngestionStatus,
} from './knowledge.repository.js';
import type { KnowledgeSourceRecord, KnowledgeSourceStatus } from './knowledge.repository.js';

export interface ListKnowledgeSourcesInput {
  userId: number;
  workspaceId: number;
  page: number;
  limit: number;
  search?: string;
  type?: KnowledgeSourceType;
  status?: KnowledgeSourceStatus;
}

export interface PaginatedKnowledgeSourcesResult {
  data: KnowledgeSourceSummaryDto[];
  meta: PaginationMeta;
}

export interface KnowledgeSourceScopeInput {
  userId: number;
  workspaceId: number;
  sourceId: number;
}

export interface ApplyIngestionStatusUpdateInput {
  workspaceId: number;
  sourceId: number;
  status: KnowledgeSourceStatus;
  error?: string | null;
}

export async function listKnowledgeSources(
  input: ListKnowledgeSourcesInput,
): Promise<PaginatedKnowledgeSourcesResult> {
  await assertOwnedWorkspace({ userId: input.userId, workspaceId: input.workspaceId });

  const filter = {
    workspaceId: input.workspaceId,
    search: input.search,
    type: input.type,
    status: input.status,
  };
  const offset = (input.page - 1) * input.limit;

  const [total, rows] = await Promise.all([
    countKnowledgeSourcesByWorkspace(filter),
    listKnowledgeSourcesByWorkspace({ ...filter, limit: input.limit, offset }),
  ]);

  return {
    data: rows.map(toKnowledgeSourceSummaryDto),
    meta: buildPaginationMeta({ page: input.page, limit: input.limit, total }),
  };
}

export async function getKnowledgeSource(
  input: KnowledgeSourceScopeInput,
): Promise<KnowledgeSourceDetailDto> {
  const [, source, assignedAgents] = await Promise.all([
    assertOwnedWorkspace({ userId: input.userId, workspaceId: input.workspaceId }),
    findKnowledgeSourceById({
      workspaceId: input.workspaceId,
      sourceId: input.sourceId,
    }),
    listAssignedAgentsForSource({
      workspaceId: input.workspaceId,
      sourceId: input.sourceId,
    }),
  ]);
  if (!source) {
    throw knowledgeSourceNotFound();
  }

  return toKnowledgeSourceDetailDto({ source, assignedAgents });
}

export async function retryKnowledgeSource(
  input: KnowledgeSourceScopeInput,
): Promise<KnowledgeSourceSummaryDto> {
  await assertOwnedWorkspace({ userId: input.userId, workspaceId: input.workspaceId });

  const claimed = await getDb().transaction(async (tx) => {
    const existing = await lockKnowledgeSourceById(
      { workspaceId: input.workspaceId, sourceId: input.sourceId },
      tx,
    );
    if (!existing) {
      throw knowledgeSourceNotFound();
    }
    if (existing.status !== 'failed') {
      throw new ConflictError('Only failed knowledge sources can be retried', 'SOURCE_NOT_FAILED');
    }

    const updated = await markKnowledgeSourceProcessing(
      { workspaceId: input.workspaceId, sourceId: input.sourceId },
      tx,
    );
    if (!updated) {
      throw new ConflictError('Only failed knowledge sources can be retried', 'SOURCE_NOT_FAILED');
    }

    const assignedAgentsCount = await countAssignedAgentsForSource(input.sourceId, tx);
    return {
      updated,
      previousErrorMessage: existing.errorMessage,
      assignedAgentsCount,
    };
  });

  try {
    const ref = await resolveIngestionRef(claimed.updated);
    await retryKnowledgeSourceIngestion({
      workspaceId: input.workspaceId,
      sourceId: input.sourceId,
      ref,
    });
  } catch (err) {
    try {
      await restoreFailedKnowledgeSource({
        workspaceId: input.workspaceId,
        sourceId: input.sourceId,
        errorMessage: claimed.previousErrorMessage,
      });
    } catch (restoreErr) {
      getLogger().error(
        {
          err: restoreErr,
          workspaceId: input.workspaceId,
          sourceId: input.sourceId,
        },
        'Failed to restore failed status after retry dispatch error',
      );
    }
    throw err;
  }

  return toKnowledgeSourceSummaryDto({
    ...claimed.updated,
    assignedAgentsCount: claimed.assignedAgentsCount,
  });
}

export async function deleteKnowledgeSource(input: KnowledgeSourceScopeInput): Promise<void> {
  const [, source] = await Promise.all([
    assertOwnedWorkspace({ userId: input.userId, workspaceId: input.workspaceId }),
    findKnowledgeSourceById({
      workspaceId: input.workspaceId,
      sourceId: input.sourceId,
    }),
  ]);
  if (!source) {
    throw knowledgeSourceNotFound();
  }

  // Purge AI Service vectors first so upstream failures preserve DB row and agent assignments.
  await purgeKnowledgeSource({
    workspaceId: input.workspaceId,
    sourceId: input.sourceId,
  });

  await deleteKnowledgeSourceById({
    workspaceId: input.workspaceId,
    sourceId: input.sourceId,
  });

  if (source.storageKey) {
    try {
      await deleteObject({ key: source.storageKey });
    } catch (err) {
      getLogger().warn(
        { err, workspaceId: input.workspaceId, sourceId: input.sourceId },
        'Best-effort object storage delete failed after knowledge source removal',
      );
    }
  }
}

export async function applyIngestionStatusUpdate(
  input: ApplyIngestionStatusUpdateInput,
  tx: DbExecutor = getDb(),
): Promise<void> {
  const errorMessage =
    input.status === 'failed' && input.error
      ? input.error.slice(0, MAX_ERROR_MESSAGE_LENGTH)
      : null;

  await updateKnowledgeSourceIngestionStatus(
    {
      workspaceId: input.workspaceId,
      sourceId: input.sourceId,
      status: input.status,
      errorMessage,
    },
    tx,
  );
}

function knowledgeSourceNotFound(): NotFoundError {
  return new NotFoundError('Knowledge source not found', 'NOT_FOUND', [
    { resource: KNOWLEDGE_RESOURCE_NAME },
  ]);
}

async function resolveIngestionRef(source: KnowledgeSourceRecord): Promise<string> {
  if (source.sourceType === 'url') {
    if (!source.url) {
      throw new Error(`Knowledge source ${source.id} has sourceType 'url' without a url.`);
    }
    return source.url;
  }

  if (!source.storageKey) {
    throw new Error(`Knowledge source ${source.id} has sourceType 'file' without a storageKey.`);
  }

  return createPresignedDownloadUrl({
    key: source.storageKey,
    expiresInSeconds: SIGNED_DOWNLOAD_URL_TTL_SECONDS,
  });
}
