import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '@/app.js';
import { getDb } from '@/config/db.js';
import { agents } from '@/database/agents.js';
import { agentsKnowledgeSources, knowledgeSources } from '@/database/knowledge.js';
import { BadGatewayError, ServiceUnavailableError } from '@/errors/app-error.js';
import {
  purgeKnowledgeSource,
  retryKnowledgeSourceIngestion,
} from '@/infra/ai-service/knowledge/knowledge-client.js';
import { createPresignedDownloadUrl, deleteObject } from '@/infra/storage/object-storage.js';
import { createTestRuntime, seedOwner } from '../helpers/test-runtime.js';
import type { TestRuntime } from '../helpers/test-runtime.js';

vi.mock('@/infra/ai-service/knowledge/knowledge-client.js', () => ({
  dispatchKnowledgeSource: vi.fn(),
  retryKnowledgeSourceIngestion: vi.fn(),
  purgeKnowledgeSource: vi.fn(),
}));

vi.mock('@/infra/storage/object-storage.js', () => ({
  initObjectStorage: vi.fn(),
  putObject: vi.fn(),
  createPresignedDownloadUrl: vi.fn(),
  deleteObject: vi.fn(),
}));

interface SeedSourceInput {
  workspaceId: number;
  userId: number;
  name: string;
  description?: string | null;
  type: 'pdf' | 'docx' | 'txt' | 'url';
  status?: 'processing' | 'ready' | 'failed';
  url?: string | null;
  storageKey?: string | null;
  errorMessage?: string | null;
  contentHash: string;
  createdAt?: Date;
}

async function seedSource(input: SeedSourceInput) {
  const fileType = input.type === 'url' ? null : input.type;
  const isUrl = fileType === null;
  const [row] = await getDb()
    .insert(knowledgeSources)
    .values({
      workspaceId: input.workspaceId,
      sourceType: isUrl ? 'url' : 'file',
      fileType,
      contentHash: input.contentHash,
      name: input.name,
      description: input.description ?? null,
      url: isUrl ? (input.url ?? 'https://example.com/docs') : null,
      storageKey: isUrl
        ? null
        : (input.storageKey ?? `workspaces/${input.workspaceId}/knowledge/test.${input.type}`),
      storageContentType: isUrl ? null : 'application/pdf',
      status: input.status ?? 'ready',
      errorMessage: input.errorMessage ?? null,
      createdBy: input.userId,
      ...(input.createdAt ? { createdAt: input.createdAt, updatedAt: input.createdAt } : {}),
    })
    .returning();
  return row;
}

async function seedAgent(input: { workspaceId: number; name: string }) {
  const [row] = await getDb()
    .insert(agents)
    .values({
      workspaceId: input.workspaceId,
      name: input.name,
      instructions: 'Be helpful.',
    })
    .returning();
  return row;
}

async function assignSourceToAgent(input: { agentId: number; sourceId: number }) {
  await getDb().insert(agentsKnowledgeSources).values({
    agentId: input.agentId,
    sourceId: input.sourceId,
  });
}

describe('Workspace Knowledge manage endpoints', () => {
  let runtime: TestRuntime;
  let app: ReturnType<typeof createApp>;

  beforeAll(async () => {
    runtime = await createTestRuntime();
    app = createApp();
  });

  beforeEach(async () => {
    await runtime.reset();
    vi.mocked(retryKnowledgeSourceIngestion).mockReset().mockResolvedValue(undefined);
    vi.mocked(purgeKnowledgeSource).mockReset().mockResolvedValue(undefined);
    vi.mocked(createPresignedDownloadUrl)
      .mockReset()
      .mockResolvedValue('https://res.cloudinary.com/signed-download');
    vi.mocked(deleteObject).mockReset().mockResolvedValue(undefined);
  });

  afterAll(async () => {
    await runtime.close();
  });

  describe('GET /api/v1/workspaces/:workspaceId/knowledge', () => {
    it('rejects unauthenticated callers with 401 and non-owners with 404', async () => {
      const owner = await seedOwner({ email: 'owner@acme.com' });
      const other = await seedOwner({ email: 'other@acme.com', workspaceName: 'Other' });

      const unauth = await request(app).get(`/api/v1/workspaces/${owner.workspace.id}/knowledge`);
      expect(unauth.status).toBe(401);

      const nonOwner = await request(app)
        .get(`/api/v1/workspaces/${owner.workspace.id}/knowledge`)
        .set('Authorization', `Bearer ${other.token}`);
      expect(nonOwner.status).toBe(404);
      expect(nonOwner.body).toEqual({
        error: { code: 'NOT_FOUND', details: [{ resource: 'workspace' }] },
      });
    });

    it('lists workspace sources newest-first with pagination, assignedAgentsCount, and no internal fields', async () => {
      const owner = await seedOwner({ email: 'list@acme.com' });
      const t1 = new Date('2026-11-28T10:00:00.000Z');
      const t2 = new Date('2026-11-28T11:00:00.000Z');

      const oldest = await seedSource({
        workspaceId: owner.workspace.id,
        userId: owner.user.id,
        name: 'Oldest PDF',
        type: 'pdf',
        contentHash: 'a'.repeat(64),
        createdAt: t1,
      });
      const tiedFirst = await seedSource({
        workspaceId: owner.workspace.id,
        userId: owner.user.id,
        name: 'Tied Earlier ID',
        type: 'url',
        contentHash: 'b'.repeat(64),
        createdAt: t2,
      });
      const tiedSecond = await seedSource({
        workspaceId: owner.workspace.id,
        userId: owner.user.id,
        name: 'Tied Later ID',
        type: 'txt',
        contentHash: 'c'.repeat(64),
        createdAt: t2,
      });

      const agent1 = await seedAgent({ workspaceId: owner.workspace.id, name: 'Support' });
      const agent2 = await seedAgent({ workspaceId: owner.workspace.id, name: 'Sales' });
      await assignSourceToAgent({ agentId: agent1.id, sourceId: tiedSecond.id });
      await assignSourceToAgent({ agentId: agent2.id, sourceId: tiedSecond.id });

      const page1 = await request(app)
        .get(`/api/v1/workspaces/${owner.workspace.id}/knowledge?page=1&limit=2`)
        .set('Authorization', `Bearer ${owner.token}`);

      expect(page1.status).toBe(200);
      expect(page1.body.meta).toEqual({ page: 1, limit: 2, total: 3, totalPages: 2 });
      expect(page1.body.data.map((row: { id: number }) => row.id)).toEqual([
        tiedSecond.id,
        tiedFirst.id,
      ]);
      expect(page1.body.data[0]).toMatchObject({
        id: tiedSecond.id,
        name: 'Tied Later ID',
        type: 'txt',
        availability: 'ready',
        assignedAgentsCount: 2,
      });
      // Ensure internal storage/hash fields are never leaked.
      expect(page1.body.data[0]).not.toHaveProperty('contentHash');
      expect(page1.body.data[0]).not.toHaveProperty('storageKey');
      expect(page1.body.data[0]).not.toHaveProperty('storageContentType');

      const page2 = await request(app)
        .get(`/api/v1/workspaces/${owner.workspace.id}/knowledge?page=2&limit=2`)
        .set('Authorization', `Bearer ${owner.token}`);
      expect(page2.status).toBe(200);
      expect(page2.body.data.map((row: { id: number }) => row.id)).toEqual([oldest.id]);
    });

    it('filters by search (escaping LIKE wildcards), type, and status, and treats empty query strings as omitted', async () => {
      const owner = await seedOwner({ email: 'filter@acme.com' });
      const pdfReady = await seedSource({
        workspaceId: owner.workspace.id,
        userId: owner.user.id,
        name: '100% Refund_Policy',
        type: 'pdf',
        status: 'ready',
        contentHash: '1'.repeat(64),
      });
      await seedSource({
        workspaceId: owner.workspace.id,
        userId: owner.user.id,
        name: '1000 RefundXPolicy',
        type: 'pdf',
        status: 'failed',
        contentHash: '2'.repeat(64),
      });
      const urlProcessing = await seedSource({
        workspaceId: owner.workspace.id,
        userId: owner.user.id,
        name: 'Help Center',
        type: 'url',
        status: 'processing',
        contentHash: '3'.repeat(64),
      });

      const emptyParams = await request(app)
        .get(
          `/api/v1/workspaces/${owner.workspace.id}/knowledge?page=&limit=&search=&type=&status=`,
        )
        .set('Authorization', `Bearer ${owner.token}`);
      expect(emptyParams.status).toBe(200);
      expect(emptyParams.body.meta.total).toBe(3);

      const escapedSearch = await request(app)
        .get(
          `/api/v1/workspaces/${owner.workspace.id}/knowledge?search=${encodeURIComponent('100% Refund_Policy')}`,
        )
        .set('Authorization', `Bearer ${owner.token}`);
      expect(escapedSearch.status).toBe(200);
      expect(escapedSearch.body.data.map((row: { id: number }) => row.id)).toEqual([pdfReady.id]);

      const byTypeAndStatus = await request(app)
        .get(`/api/v1/workspaces/${owner.workspace.id}/knowledge?type=url&status=processing`)
        .set('Authorization', `Bearer ${owner.token}`);
      expect(byTypeAndStatus.status).toBe(200);
      expect(byTypeAndStatus.body.data.map((row: { id: number }) => row.id)).toEqual([
        urlProcessing.id,
      ]);

      const invalidType = await request(app)
        .get(`/api/v1/workspaces/${owner.workspace.id}/knowledge?type=csv`)
        .set('Authorization', `Bearer ${owner.token}`);
      expect(invalidType.status).toBe(422);
      expect(invalidType.body.error.code).toBe('VALIDATION_ERROR');
    });
  });

  describe('GET /api/v1/workspaces/:workspaceId/knowledge/:sourceId', () => {
    it('returns source detail with url, errorMessage, and assignedAgents sorted by name ASC, id ASC', async () => {
      const owner = await seedOwner({ email: 'detail@acme.com' });
      const source = await seedSource({
        workspaceId: owner.workspace.id,
        userId: owner.user.id,
        name: 'Pricing Page',
        description: 'Public pricing table',
        type: 'url',
        status: 'failed',
        url: 'https://example.com/pricing',
        errorMessage: 'fetch_failed',
        contentHash: 'd'.repeat(64),
      });

      const zAgent = await seedAgent({ workspaceId: owner.workspace.id, name: 'Zeta' });
      const bAgent = await seedAgent({ workspaceId: owner.workspace.id, name: 'Beta' });
      const aAgent = await seedAgent({ workspaceId: owner.workspace.id, name: 'Alpha' });
      await assignSourceToAgent({ agentId: zAgent.id, sourceId: source.id });
      await assignSourceToAgent({ agentId: bAgent.id, sourceId: source.id });
      await assignSourceToAgent({ agentId: aAgent.id, sourceId: source.id });

      const res = await request(app)
        .get(`/api/v1/workspaces/${owner.workspace.id}/knowledge/${source.id}`)
        .set('Authorization', `Bearer ${owner.token}`);

      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({
        id: source.id,
        name: 'Pricing Page',
        description: 'Public pricing table',
        type: 'url',
        availability: 'failed',
        url: 'https://example.com/pricing',
        errorMessage: 'fetch_failed',
        assignedAgentsCount: 3,
        assignedAgents: [
          { id: aAgent.id, name: 'Alpha' },
          { id: bAgent.id, name: 'Beta' },
          { id: zAgent.id, name: 'Zeta' },
        ],
      });
      expect(res.body.data).not.toHaveProperty('contentHash');
      expect(res.body.data).not.toHaveProperty('storageKey');
    });

    it('returns 404 knowledge_source for missing or cross-workspace source', async () => {
      const owner1 = await seedOwner({ email: 'iso1@acme.com', workspaceName: 'W1' });
      const owner2 = await seedOwner({ email: 'iso2@acme.com', workspaceName: 'W2' });
      const otherSource = await seedSource({
        workspaceId: owner2.workspace.id,
        userId: owner2.user.id,
        name: 'Other Source',
        type: 'pdf',
        contentHash: 'e'.repeat(64),
      });

      const res = await request(app)
        .get(`/api/v1/workspaces/${owner1.workspace.id}/knowledge/${otherSource.id}`)
        .set('Authorization', `Bearer ${owner1.token}`);

      expect(res.status).toBe(404);
      expect(res.body).toEqual({
        error: { code: 'NOT_FOUND', details: [{ resource: 'knowledge_source' }] },
      });
    });
  });

  describe('POST /api/v1/workspaces/:workspaceId/knowledge/:sourceId/retry', () => {
    it('retries a failed file source with a fresh 30-minute signed URL and clears errorMessage', async () => {
      const owner = await seedOwner({ email: 'retry-file@acme.com' });
      const source = await seedSource({
        workspaceId: owner.workspace.id,
        userId: owner.user.id,
        name: 'Handbook.pdf',
        type: 'pdf',
        status: 'failed',
        storageKey: `workspaces/${owner.workspace.id}/knowledge/handbook.pdf`,
        errorMessage: 'parse_error',
        contentHash: 'f'.repeat(64),
      });

      const res = await request(app)
        .post(`/api/v1/workspaces/${owner.workspace.id}/knowledge/${source.id}/retry`)
        .set('Authorization', `Bearer ${owner.token}`);

      expect(res.status).toBe(202);
      expect(res.body.data).toMatchObject({
        id: source.id,
        type: 'pdf',
        availability: 'processing',
        assignedAgentsCount: 0,
      });
      expect(createPresignedDownloadUrl).toHaveBeenCalledWith({
        key: `workspaces/${owner.workspace.id}/knowledge/handbook.pdf`,
        expiresInSeconds: 1800,
      });
      expect(retryKnowledgeSourceIngestion).toHaveBeenCalledWith({
        workspaceId: owner.workspace.id,
        sourceId: source.id,
        ref: 'https://res.cloudinary.com/signed-download',
      });

      const [row] = await getDb()
        .select()
        .from(knowledgeSources)
        .where(eq(knowledgeSources.id, source.id));
      expect(row.status).toBe('processing');
      expect(row.errorMessage).toBeNull();
    });

    it('retries a failed URL source using its stored URL without signing storage', async () => {
      const owner = await seedOwner({ email: 'retry-url@acme.com' });
      const source = await seedSource({
        workspaceId: owner.workspace.id,
        userId: owner.user.id,
        name: 'Docs',
        type: 'url',
        url: 'https://example.com/guide',
        status: 'failed',
        errorMessage: 'timeout',
        contentHash: '9'.repeat(64),
      });

      const res = await request(app)
        .post(`/api/v1/workspaces/${owner.workspace.id}/knowledge/${source.id}/retry`)
        .set('Authorization', `Bearer ${owner.token}`);

      expect(res.status).toBe(202);
      expect(createPresignedDownloadUrl).not.toHaveBeenCalled();
      expect(retryKnowledgeSourceIngestion).toHaveBeenCalledWith({
        workspaceId: owner.workspace.id,
        sourceId: source.id,
        ref: 'https://example.com/guide',
      });
    });

    it('returns 409 SOURCE_NOT_FAILED for ready or processing sources', async () => {
      const owner = await seedOwner({ email: 'retry-409@acme.com' });
      const readySource = await seedSource({
        workspaceId: owner.workspace.id,
        userId: owner.user.id,
        name: 'Ready Source',
        type: 'url',
        status: 'ready',
        contentHash: '8'.repeat(64),
      });

      const res = await request(app)
        .post(`/api/v1/workspaces/${owner.workspace.id}/knowledge/${readySource.id}/retry`)
        .set('Authorization', `Bearer ${owner.token}`);

      expect(res.status).toBe(409);
      expect(res.body).toEqual({ error: { code: 'SOURCE_NOT_FAILED' } });
      expect(retryKnowledgeSourceIngestion).not.toHaveBeenCalled();
    });

    it('blocks concurrent double-retry so ingestion is dispatched only once', async () => {
      const owner = await seedOwner({ email: 'retry-race@acme.com' });
      const source = await seedSource({
        workspaceId: owner.workspace.id,
        userId: owner.user.id,
        name: 'Race Source',
        type: 'url',
        status: 'failed',
        errorMessage: 'boom',
        contentHash: '7'.repeat(64),
      });

      const [res1, res2] = await Promise.all([
        request(app)
          .post(`/api/v1/workspaces/${owner.workspace.id}/knowledge/${source.id}/retry`)
          .set('Authorization', `Bearer ${owner.token}`),
        request(app)
          .post(`/api/v1/workspaces/${owner.workspace.id}/knowledge/${source.id}/retry`)
          .set('Authorization', `Bearer ${owner.token}`),
      ]);

      expect([res1.status, res2.status].sort()).toEqual([202, 409]);
      expect(retryKnowledgeSourceIngestion).toHaveBeenCalledTimes(1);
    });

    it('restores failed status and previous errorMessage when signing or AI Service fails', async () => {
      const owner = await seedOwner({ email: 'retry-rollback@acme.com' });
      const source = await seedSource({
        workspaceId: owner.workspace.id,
        userId: owner.user.id,
        name: 'Rollback.pdf',
        type: 'pdf',
        status: 'failed',
        errorMessage: 'previous_failure_reason',
        contentHash: '6'.repeat(64),
      });

      vi.mocked(retryKnowledgeSourceIngestion).mockRejectedValueOnce(
        new ServiceUnavailableError('AI down', 'UPSTREAM_UNAVAILABLE', [{ service: 'ai_service' }]),
      );

      const aiFail = await request(app)
        .post(`/api/v1/workspaces/${owner.workspace.id}/knowledge/${source.id}/retry`)
        .set('Authorization', `Bearer ${owner.token}`);
      expect(aiFail.status).toBe(503);
      expect(aiFail.body).toEqual({
        error: { code: 'UPSTREAM_UNAVAILABLE', details: [{ service: 'ai_service' }] },
      });

      const [afterAiFail] = await getDb()
        .select()
        .from(knowledgeSources)
        .where(eq(knowledgeSources.id, source.id));
      expect(afterAiFail.status).toBe('failed');
      expect(afterAiFail.errorMessage).toBe('previous_failure_reason');

      vi.mocked(createPresignedDownloadUrl).mockRejectedValueOnce(
        new ServiceUnavailableError('Storage down', 'UPSTREAM_UNAVAILABLE', [
          { service: 'storage' },
        ]),
      );

      const storageFail = await request(app)
        .post(`/api/v1/workspaces/${owner.workspace.id}/knowledge/${source.id}/retry`)
        .set('Authorization', `Bearer ${owner.token}`);
      expect(storageFail.status).toBe(503);
      expect(storageFail.body).toEqual({
        error: { code: 'UPSTREAM_UNAVAILABLE', details: [{ service: 'storage' }] },
      });

      const [afterStorageFail] = await getDb()
        .select()
        .from(knowledgeSources)
        .where(eq(knowledgeSources.id, source.id));
      expect(afterStorageFail.status).toBe('failed');
      expect(afterStorageFail.errorMessage).toBe('previous_failure_reason');
    });
  });

  describe('DELETE /api/v1/workspaces/:workspaceId/knowledge/:sourceId', () => {
    it('purges vectors first, deletes DB row and cascaded assignments, and best-effort deletes storage object', async () => {
      const owner = await seedOwner({ email: 'delete-ok@acme.com' });
      const source = await seedSource({
        workspaceId: owner.workspace.id,
        userId: owner.user.id,
        name: 'To Delete.pdf',
        type: 'pdf',
        storageKey: `workspaces/${owner.workspace.id}/knowledge/to-delete.pdf`,
        contentHash: '5'.repeat(64),
      });
      const agent = await seedAgent({ workspaceId: owner.workspace.id, name: 'Helper' });
      await assignSourceToAgent({ agentId: agent.id, sourceId: source.id });

      const res = await request(app)
        .delete(`/api/v1/workspaces/${owner.workspace.id}/knowledge/${source.id}`)
        .set('Authorization', `Bearer ${owner.token}`);

      expect(res.status).toBe(204);
      expect(purgeKnowledgeSource).toHaveBeenCalledWith({
        workspaceId: owner.workspace.id,
        sourceId: source.id,
      });
      expect(deleteObject).toHaveBeenCalledWith({
        key: `workspaces/${owner.workspace.id}/knowledge/to-delete.pdf`,
      });

      const remainingSources = await getDb()
        .select()
        .from(knowledgeSources)
        .where(eq(knowledgeSources.id, source.id));
      expect(remainingSources).toHaveLength(0);

      const remainingAssignments = await getDb()
        .select()
        .from(agentsKnowledgeSources)
        .where(eq(agentsKnowledgeSources.sourceId, source.id));
      expect(remainingAssignments).toHaveLength(0);
    });

    it('still returns 204 when best-effort storage deletion fails', async () => {
      const owner = await seedOwner({ email: 'delete-blob-fail@acme.com' });
      const source = await seedSource({
        workspaceId: owner.workspace.id,
        userId: owner.user.id,
        name: 'Blob Fail.pdf',
        type: 'pdf',
        storageKey: `workspaces/${owner.workspace.id}/knowledge/blob-fail.pdf`,
        contentHash: '4'.repeat(64),
      });
      vi.mocked(deleteObject).mockRejectedValueOnce(
        new ServiceUnavailableError('Storage error', 'UPSTREAM_UNAVAILABLE', [
          { service: 'storage' },
        ]),
      );

      const res = await request(app)
        .delete(`/api/v1/workspaces/${owner.workspace.id}/knowledge/${source.id}`)
        .set('Authorization', `Bearer ${owner.token}`);

      expect(res.status).toBe(204);
      const remaining = await getDb()
        .select()
        .from(knowledgeSources)
        .where(eq(knowledgeSources.id, source.id));
      expect(remaining).toHaveLength(0);
    });

    it('preserves DB row and assignments when AI Service purge fails with 502 or 503', async () => {
      const owner = await seedOwner({ email: 'delete-ai-fail@acme.com' });
      const source = await seedSource({
        workspaceId: owner.workspace.id,
        userId: owner.user.id,
        name: 'Keep Me.pdf',
        type: 'pdf',
        storageKey: `workspaces/${owner.workspace.id}/knowledge/keep-me.pdf`,
        contentHash: '0'.repeat(64),
      });
      const agent = await seedAgent({ workspaceId: owner.workspace.id, name: 'Keeper' });
      await assignSourceToAgent({ agentId: agent.id, sourceId: source.id });

      vi.mocked(purgeKnowledgeSource).mockRejectedValueOnce(new BadGatewayError('Bad response'));

      const res = await request(app)
        .delete(`/api/v1/workspaces/${owner.workspace.id}/knowledge/${source.id}`)
        .set('Authorization', `Bearer ${owner.token}`);

      expect(res.status).toBe(502);
      expect(res.body).toEqual({ error: { code: 'UPSTREAM_INVALID_RESPONSE' } });
      expect(deleteObject).not.toHaveBeenCalled();

      const remainingSources = await getDb()
        .select()
        .from(knowledgeSources)
        .where(eq(knowledgeSources.id, source.id));
      expect(remainingSources).toHaveLength(1);

      const remainingAssignments = await getDb()
        .select()
        .from(agentsKnowledgeSources)
        .where(eq(agentsKnowledgeSources.sourceId, source.id));
      expect(remainingAssignments).toHaveLength(1);
    });
  });
});
