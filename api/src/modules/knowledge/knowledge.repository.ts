import { and, eq } from 'drizzle-orm';
import { getDb } from '../../config/db.js';
import type { DbExecutor } from '../../config/db.js';
import { knowledgeSources } from '../../database/knowledge.js';

export type KnowledgeSourceStatus = (typeof knowledgeSources.$inferSelect)['status'];

export interface UpdateKnowledgeSourceIngestionStatusInput {
  workspaceId: number;
  sourceId: number;
  status: KnowledgeSourceStatus;
  errorMessage: string | null;
}

export async function updateKnowledgeSourceIngestionStatus(
  input: UpdateKnowledgeSourceIngestionStatusInput,
  tx: DbExecutor = getDb(),
): Promise<void> {
  const baseScope = and(
    eq(knowledgeSources.id, input.sourceId),
    eq(knowledgeSources.workspaceId, input.workspaceId),
  );

  // Never regress a source that has already reached a terminal ready/failed state.
  const whereClause =
    input.status === 'processing'
      ? and(baseScope, eq(knowledgeSources.status, 'processing'))
      : baseScope;

  await tx
    .update(knowledgeSources)
    .set({
      status: input.status,
      errorMessage: input.errorMessage,
      updatedAt: new Date(),
    })
    .where(whereClause);
}
