import { and, asc, count, desc, eq, ilike, ne } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { getDb } from '../../config/db.js';
import type { DbExecutor } from '../../config/db.js';
import { agents } from '../../database/agents.js';
import { agentsKnowledgeSources, knowledgeSources } from '../../database/knowledge.js';
import { escapeLikePattern } from '../../shared/pagination.js';
import type { KnowledgeSourceType } from './knowledge.mapper.js';

export type KnowledgeSourceRecord = typeof knowledgeSources.$inferSelect;
export type KnowledgeSourceStatus = KnowledgeSourceRecord['status'];
export type KnowledgeSourceWithAgentCount = KnowledgeSourceRecord & {
  assignedAgentsCount: number;
};
export type AssignedAgentRecord = Pick<typeof agents.$inferSelect, 'id' | 'name'>;

export interface ListKnowledgeSourcesFilter {
  workspaceId: number;
  search?: string;
  type?: KnowledgeSourceType;
  status?: KnowledgeSourceStatus;
}

export interface UpdateKnowledgeSourceIngestionStatusInput {
  workspaceId: number;
  sourceId: number;
  status: KnowledgeSourceStatus;
  errorMessage: string | null;
}

export interface InsertKnowledgeSourceInput {
  workspaceId: number;
  sourceType: KnowledgeSourceRecord['sourceType'];
  contentHash: string;
  name: string;
  description: string | null;
  url: string | null;
  fileType: KnowledgeSourceRecord['fileType'];
  storageKey: string | null;
  storageContentType: string | null;
  createdBy: number;
}

const knowledgeSourceWithCountSelect = {
  id: knowledgeSources.id,
  workspaceId: knowledgeSources.workspaceId,
  sourceType: knowledgeSources.sourceType,
  contentHash: knowledgeSources.contentHash,
  name: knowledgeSources.name,
  description: knowledgeSources.description,
  url: knowledgeSources.url,
  fileType: knowledgeSources.fileType,
  storageKey: knowledgeSources.storageKey,
  storageContentType: knowledgeSources.storageContentType,
  status: knowledgeSources.status,
  errorMessage: knowledgeSources.errorMessage,
  createdBy: knowledgeSources.createdBy,
  createdAt: knowledgeSources.createdAt,
  updatedAt: knowledgeSources.updatedAt,
  assignedAgentsCount: count(agentsKnowledgeSources.agentId),
};

export async function countKnowledgeSourcesByWorkspace(
  input: ListKnowledgeSourcesFilter,
  tx: DbExecutor = getDb(),
): Promise<number> {
  const [row] = await tx
    .select({ total: count(knowledgeSources.id) })
    .from(knowledgeSources)
    .where(buildWorkspaceKnowledgeFilter(input));

  return Number(row?.total ?? 0);
}

export async function listKnowledgeSourcesByWorkspace(
  input: ListKnowledgeSourcesFilter & { limit: number; offset: number },
  tx: DbExecutor = getDb(),
): Promise<KnowledgeSourceWithAgentCount[]> {
  const rows = await tx
    .select(knowledgeSourceWithCountSelect)
    .from(knowledgeSources)
    .leftJoin(agentsKnowledgeSources, eq(agentsKnowledgeSources.sourceId, knowledgeSources.id))
    .where(buildWorkspaceKnowledgeFilter(input))
    .groupBy(knowledgeSources.id)
    .orderBy(desc(knowledgeSources.createdAt), desc(knowledgeSources.id))
    .limit(input.limit)
    .offset(input.offset);

  return rows.map((row) => ({
    ...row,
    assignedAgentsCount: Number(row.assignedAgentsCount),
  }));
}

export async function findKnowledgeSourceById(
  input: { workspaceId: number; sourceId: number },
  tx: DbExecutor = getDb(),
): Promise<KnowledgeSourceRecord | null> {
  const [row] = await tx
    .select()
    .from(knowledgeSources)
    .where(
      and(
        eq(knowledgeSources.id, input.sourceId),
        eq(knowledgeSources.workspaceId, input.workspaceId),
      ),
    )
    .limit(1);

  return row ?? null;
}

export async function lockKnowledgeSourceById(
  input: { workspaceId: number; sourceId: number },
  tx: DbExecutor = getDb(),
): Promise<KnowledgeSourceRecord | null> {
  const [row] = await tx
    .select()
    .from(knowledgeSources)
    .where(
      and(
        eq(knowledgeSources.id, input.sourceId),
        eq(knowledgeSources.workspaceId, input.workspaceId),
      ),
    )
    .for('update');

  return row ?? null;
}

export async function markKnowledgeSourceProcessing(
  input: { workspaceId: number; sourceId: number },
  tx: DbExecutor = getDb(),
): Promise<KnowledgeSourceRecord | null> {
  const [row] = await tx
    .update(knowledgeSources)
    .set({
      status: 'processing',
      errorMessage: null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(knowledgeSources.id, input.sourceId),
        eq(knowledgeSources.workspaceId, input.workspaceId),
        eq(knowledgeSources.status, 'failed'),
      ),
    )
    .returning();

  return row ?? null;
}

export async function restoreFailedKnowledgeSource(
  input: { workspaceId: number; sourceId: number; errorMessage: string | null },
  tx: DbExecutor = getDb(),
): Promise<void> {
  await tx
    .update(knowledgeSources)
    .set({
      status: 'failed',
      errorMessage: input.errorMessage,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(knowledgeSources.id, input.sourceId),
        eq(knowledgeSources.workspaceId, input.workspaceId),
        eq(knowledgeSources.status, 'processing'),
      ),
    );
}

export async function listAssignedAgentsForSource(
  input: { workspaceId: number; sourceId: number },
  tx: DbExecutor = getDb(),
): Promise<AssignedAgentRecord[]> {
  return tx
    .select({
      id: agents.id,
      name: agents.name,
    })
    .from(agentsKnowledgeSources)
    .innerJoin(agents, eq(agents.id, agentsKnowledgeSources.agentId))
    .where(
      and(
        eq(agentsKnowledgeSources.sourceId, input.sourceId),
        eq(agents.workspaceId, input.workspaceId),
      ),
    )
    .orderBy(asc(agents.name), asc(agents.id));
}

export async function countAssignedAgentsForSource(
  sourceId: number,
  tx: DbExecutor = getDb(),
): Promise<number> {
  const [row] = await tx
    .select({ total: count(agentsKnowledgeSources.agentId) })
    .from(agentsKnowledgeSources)
    .where(eq(agentsKnowledgeSources.sourceId, sourceId));

  return Number(row?.total ?? 0);
}

export async function findKnowledgeSourceByHash(
  input: { workspaceId: number; contentHash: string },
  tx: DbExecutor = getDb(),
): Promise<KnowledgeSourceRecord | null> {
  const [row] = await tx
    .select()
    .from(knowledgeSources)
    .where(
      and(
        eq(knowledgeSources.workspaceId, input.workspaceId),
        eq(knowledgeSources.contentHash, input.contentHash),
      ),
    )
    .limit(1);

  return row ?? null;
}

export async function insertKnowledgeSource(
  input: InsertKnowledgeSourceInput,
  tx: DbExecutor = getDb(),
): Promise<KnowledgeSourceRecord> {
  const [row] = await tx
    .insert(knowledgeSources)
    .values({
      workspaceId: input.workspaceId,
      sourceType: input.sourceType,
      contentHash: input.contentHash,
      name: input.name,
      description: input.description,
      url: input.url,
      fileType: input.fileType,
      storageKey: input.storageKey,
      storageContentType: input.storageContentType,
      status: 'processing',
      createdBy: input.createdBy,
    })
    .returning();

  return row;
}

export async function deleteKnowledgeSourceById(
  input: { workspaceId: number; sourceId: number },
  tx: DbExecutor = getDb(),
): Promise<boolean> {
  const rows = await tx
    .delete(knowledgeSources)
    .where(
      and(
        eq(knowledgeSources.id, input.sourceId),
        eq(knowledgeSources.workspaceId, input.workspaceId),
      ),
    )
    .returning({ id: knowledgeSources.id });

  return rows.length > 0;
}

export async function updateKnowledgeSourceIngestionStatus(
  input: UpdateKnowledgeSourceIngestionStatusInput,
  tx: DbExecutor = getDb(),
): Promise<void> {
  const baseScope = and(
    eq(knowledgeSources.id, input.sourceId),
    eq(knowledgeSources.workspaceId, input.workspaceId),
  );

  // Never regress a ready/failed source back to processing, and keep ready strictly terminal.
  const whereClause =
    input.status === 'processing'
      ? and(baseScope, eq(knowledgeSources.status, 'processing'))
      : input.status === 'failed'
        ? and(baseScope, ne(knowledgeSources.status, 'ready'))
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

function buildWorkspaceKnowledgeFilter(input: ListKnowledgeSourcesFilter): SQL | undefined {
  const conditions: SQL[] = [eq(knowledgeSources.workspaceId, input.workspaceId)];

  if (input.search) {
    conditions.push(ilike(knowledgeSources.name, `%${escapeLikePattern(input.search)}%`));
  }

  if (input.type === 'url') {
    conditions.push(eq(knowledgeSources.sourceType, 'url'));
  } else if (input.type) {
    conditions.push(eq(knowledgeSources.sourceType, 'file'));
    conditions.push(eq(knowledgeSources.fileType, input.type));
  }

  if (input.status) {
    conditions.push(eq(knowledgeSources.status, input.status));
  }

  return and(...conditions);
}
