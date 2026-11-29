import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '@/app.js';
import { getDb } from '@/config/db.js';
import { getConfig, initConfig } from '@/config/env.js';
import { getLogger } from '@/config/logger.js';
import { knowledgeSources } from '@/database/knowledge.js';
import {
  dispatchKnowledgeSource,
  purgeKnowledgeSource,
  retryKnowledgeSourceIngestion,
} from '@/infra/ai-service/knowledge-client.js';
import { MOCK_INGESTION_DELAY_MS } from '@/infra/ai-service/knowledge-mock-client.js';
import { createUser } from '@/modules/auth/auth.repository.js';
import { insertWorkspace } from '@/modules/workspaces/workspaces.repository.js';
import { createTestRuntime, initTestConfig } from '../helpers/test-runtime.js';
import type { TestRuntime } from '../helpers/test-runtime.js';

interface SeededSource {
  id: number;
  workspaceId: number;
}

async function seedWorkspaceAndSource(input: {
  email: string;
  workspaceName: string;
  contentHash: string;
  status?: 'processing' | 'ready' | 'failed';
  errorMessage?: string | null;
}): Promise<SeededSource> {
  const user = await createUser({
    name: 'Owner',
    email: input.email,
    passwordHash: 'hash',
  });
  const workspace = await insertWorkspace({
    ownerId: user.id,
    name: input.workspaceName,
  });
  const [source] = await getDb()
    .insert(knowledgeSources)
    .values({
      workspaceId: workspace.id,
      sourceType: 'url',
      contentHash: input.contentHash,
      name: 'Company FAQ',
      url: 'https://example.com/faq',
      status: input.status ?? 'processing',
      errorMessage: input.errorMessage ?? null,
      createdBy: user.id,
    })
    .returning();

  return { id: source.id, workspaceId: workspace.id };
}

async function findSourceRow(sourceId: number) {
  const [row] = await getDb()
    .select()
    .from(knowledgeSources)
    .where(eq(knowledgeSources.id, sourceId))
    .limit(1);
  return row ?? null;
}

function buildIngestionWebhookBody(overrides: {
  event_id?: string;
  workspace_id: number;
  data: Record<string, unknown>;
  type?: string;
  ts?: string;
}) {
  return {
    event_id: overrides.event_id ?? 'evt-default-1',
    ts: overrides.ts ?? '2026-11-29T12:00:00.000Z',
    type: overrides.type ?? 'ingestion.status',
    workspace_id: overrides.workspace_id,
    job_id: 'job-123',
    data: overrides.data,
  };
}

describe('AI Webhooks HTTP integration (POST /webhooks/ai)', () => {
  let runtime: TestRuntime;

  beforeAll(async () => {
    runtime = await createTestRuntime();
  });

  afterAll(async () => {
    await runtime.close();
  });

  beforeEach(async () => {
    await runtime.reset();
    initTestConfig();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('rejects missing, malformed, and mismatched AI_IDENTITY_TOKEN bearer credentials with 401', async () => {
    const app = createApp();
    const validToken = getConfig().AI_IDENTITY_TOKEN;
    const payload = buildIngestionWebhookBody({
      workspace_id: 1,
      data: { source_id: 1, status: 'ready' },
    });

    const missing = await request(app).post('/webhooks/ai').send(payload);
    expect(missing.status).toBe(401);
    expect(missing.body).toEqual({ error: { code: 'UNAUTHENTICATED' } });

    const wrongScheme = await request(app)
      .post('/webhooks/ai')
      .set('Authorization', `Basic ${validToken}`)
      .send(payload);
    expect(wrongScheme.status).toBe(401);
    expect(wrongScheme.body).toEqual({ error: { code: 'UNAUTHENTICATED' } });

    const emptyBearer = await request(app)
      .post('/webhooks/ai')
      .set('Authorization', 'Bearer    ')
      .send(payload);
    expect(emptyBearer.status).toBe(401);
    expect(emptyBearer.body).toEqual({ error: { code: 'UNAUTHENTICATED' } });

    const differentLength = await request(app)
      .post('/webhooks/ai')
      .set('Authorization', 'Bearer short-wrong-token')
      .send(payload);
    expect(differentLength.status).toBe(401);
    expect(differentLength.body).toEqual({ error: { code: 'UNAUTHENTICATED' } });

    const sameLengthMismatch = `${validToken.slice(0, -1)}${validToken.endsWith('x') ? 'y' : 'x'}`;
    const wrongSameLength = await request(app)
      .post('/webhooks/ai')
      .set('Authorization', `Bearer ${sameLengthMismatch}`)
      .send(payload);
    expect(wrongSameLength.status).toBe(401);
    expect(wrongSameLength.body).toEqual({ error: { code: 'UNAUTHENTICATED' } });
  });

  it('returns 400 MALFORMED_REQUEST on invalid JSON and 413 PAYLOAD_TOO_LARGE above 100kb', async () => {
    const app = createApp();
    const token = getConfig().AI_IDENTITY_TOKEN;

    const malformed = await request(app)
      .post('/webhooks/ai')
      .set('Authorization', `Bearer ${token}`)
      .set('Content-Type', 'application/json')
      .send('{"event_id":');
    expect(malformed.status).toBe(400);
    expect(malformed.body).toEqual({ error: { code: 'MALFORMED_REQUEST' } });

    const oversized = await request(app)
      .post('/webhooks/ai')
      .set('Authorization', `Bearer ${token}`)
      .send(
        buildIngestionWebhookBody({
          workspace_id: 1,
          data: { source_id: 1, status: 'failed', error: 'x'.repeat(110_000) },
        }),
      );
    expect(oversized.status).toBe(413);
    expect(oversized.body).toEqual({ error: { code: 'PAYLOAD_TOO_LARGE' } });
  });

  it('returns 422 VALIDATION_ERROR on malformed envelope and malformed ingestion.status data', async () => {
    const app = createApp();
    const token = getConfig().AI_IDENTITY_TOKEN;

    const badEnvelope = await request(app)
      .post('/webhooks/ai')
      .set('Authorization', `Bearer ${token}`)
      .send({
        ts: 'not-a-timestamp',
        type: 'ingestion.status',
        workspace_id: 9_999_999_999,
        unexpected_field: true,
        data: {},
      });
    expect(badEnvelope.status).toBe(422);
    expect(badEnvelope.body.error.code).toBe('VALIDATION_ERROR');
    const envelopeFields = (badEnvelope.body.error.details as Array<{ field: string }>).map(
      (d) => d.field,
    );
    expect(envelopeFields).toEqual(expect.arrayContaining(['event_id', 'ts', 'workspace_id']));

    const badData = await request(app)
      .post('/webhooks/ai')
      .set('Authorization', `Bearer ${token}`)
      .send(
        buildIngestionWebhookBody({
          event_id: 'evt-bad-data',
          workspace_id: 1,
          data: {
            status: 'unknown_status',
            chunks: -5,
            extra_key: 'not-allowed',
          },
        }),
      );
    expect(badData.status).toBe(422);
    expect(badData.body.error.code).toBe('VALIDATION_ERROR');
    expect(badData.body.error.details).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: 'data.source_id', code: 'invalid_type' }),
        expect.objectContaining({ field: 'data.status', code: 'invalid_value' }),
        expect.objectContaining({ field: 'data.chunks', code: 'too_small' }),
        expect.objectContaining({ field: 'data', code: 'unrecognized_keys' }),
      ]),
    );
  });

  it('transitions processing -> ready (clearing errorMessage) and processing -> failed (truncating error to 1000 chars)', async () => {
    const app = createApp();
    const token = getConfig().AI_IDENTITY_TOKEN;

    const sourceA = await seedWorkspaceAndSource({
      email: 'a@acm.com',
      workspaceName: 'Workspace A',
      contentHash: 'a'.repeat(64),
      status: 'processing',
      errorMessage: 'previous_error',
    });

    const readyRes = await request(app)
      .post('/webhooks/ai')
      .set('Authorization', `Bearer ${token}`)
      .send(
        buildIngestionWebhookBody({
          event_id: 'evt-ready-1',
          workspace_id: sourceA.workspaceId,
          data: { source_id: sourceA.id, status: 'ready', chunks: 42, error: null },
        }),
      );
    expect(readyRes.status).toBe(204);
    expect(readyRes.text).toBe('');

    const readyRow = await findSourceRow(sourceA.id);
    expect(readyRow?.status).toBe('ready');
    expect(readyRow?.errorMessage).toBeNull();

    const sourceB = await seedWorkspaceAndSource({
      email: 'b@acm.com',
      workspaceName: 'Workspace B',
      contentHash: 'b'.repeat(64),
      status: 'processing',
    });

    const longError = 'e'.repeat(1_500);
    const failedRes = await request(app)
      .post('/webhooks/ai')
      .set('Authorization', `Bearer ${token}`)
      .send(
        buildIngestionWebhookBody({
          event_id: 'evt-failed-1',
          workspace_id: sourceB.workspaceId,
          data: { source_id: sourceB.id, status: 'failed', chunks: 0, error: longError },
        }),
      );
    expect(failedRes.status).toBe(204);

    const failedRow = await findSourceRow(sourceB.id);
    expect(failedRow?.status).toBe('failed');
    expect(failedRow?.errorMessage).toHaveLength(1_000);
    expect(failedRow?.errorMessage).toBe('e'.repeat(1_000));
  });

  it('ignores stale processing updates for ready and failed sources without regressing status or errorMessage', async () => {
    const app = createApp();
    const token = getConfig().AI_IDENTITY_TOKEN;

    const readySource = await seedWorkspaceAndSource({
      email: 'ready@acm.com',
      workspaceName: 'Ready WS',
      contentHash: 'c'.repeat(64),
      status: 'ready',
      errorMessage: null,
    });
    const failedSource = await seedWorkspaceAndSource({
      email: 'failed@acm.com',
      workspaceName: 'Failed WS',
      contentHash: 'd'.repeat(64),
      status: 'failed',
      errorMessage: 'fetch_failed',
    });

    const staleReadyRes = await request(app)
      .post('/webhooks/ai')
      .set('Authorization', `Bearer ${token}`)
      .send(
        buildIngestionWebhookBody({
          event_id: 'evt-stale-ready',
          workspace_id: readySource.workspaceId,
          data: { source_id: readySource.id, status: 'processing', chunks: null, error: null },
        }),
      );
    expect(staleReadyRes.status).toBe(204);

    const staleFailedRes = await request(app)
      .post('/webhooks/ai')
      .set('Authorization', `Bearer ${token}`)
      .send(
        buildIngestionWebhookBody({
          event_id: 'evt-stale-failed',
          workspace_id: failedSource.workspaceId,
          data: { source_id: failedSource.id, status: 'processing', chunks: null, error: null },
        }),
      );
    expect(staleFailedRes.status).toBe(204);

    expect((await findSourceRow(readySource.id))?.status).toBe('ready');
    const failedAfter = await findSourceRow(failedSource.id);
    expect(failedAfter?.status).toBe('failed');
    expect(failedAfter?.errorMessage).toBe('fetch_failed');
  });

  it('returns 204 for deleted/missing sources and enforces workspace tenant isolation', async () => {
    const app = createApp();
    const token = getConfig().AI_IDENTITY_TOKEN;

    const sourceA = await seedWorkspaceAndSource({
      email: 'tenant-a@acm.com',
      workspaceName: 'Tenant A',
      contentHash: '1'.repeat(64),
      status: 'processing',
    });
    const sourceB = await seedWorkspaceAndSource({
      email: 'tenant-b@acm.com',
      workspaceName: 'Tenant B',
      contentHash: '2'.repeat(64),
      status: 'processing',
    });

    const missingSourceRes = await request(app)
      .post('/webhooks/ai')
      .set('Authorization', `Bearer ${token}`)
      .send(
        buildIngestionWebhookBody({
          event_id: 'evt-missing-source',
          workspace_id: sourceA.workspaceId,
          data: { source_id: 999_999, status: 'ready', chunks: 10, error: null },
        }),
      );
    expect(missingSourceRes.status).toBe(204);

    // Workspace A webhook targeting Workspace B's source must NOT update Workspace B's row.
    const crossTenantRes = await request(app)
      .post('/webhooks/ai')
      .set('Authorization', `Bearer ${token}`)
      .send(
        buildIngestionWebhookBody({
          event_id: 'evt-cross-tenant',
          workspace_id: sourceA.workspaceId,
          data: { source_id: sourceB.id, status: 'ready', chunks: 10, error: null },
        }),
      );
    expect(crossTenantRes.status).toBe(204);

    expect((await findSourceRow(sourceB.id))?.status).toBe('processing');
  });

  it('deduplicates repeated event_id deliveries and allows retry when first attempt fails', async () => {
    const app = createApp();
    const token = getConfig().AI_IDENTITY_TOKEN;

    const source = await seedWorkspaceAndSource({
      email: 'dedup@acm.com',
      workspaceName: 'Dedup WS',
      contentHash: '3'.repeat(64),
      status: 'processing',
    });

    // Simulate transient DB failure on first delivery: event_id must NOT be cached.
    vi.spyOn(getDb(), 'update').mockImplementationOnce(() => {
      throw new Error('transient database outage');
    });

    const failedAttempt = await request(app)
      .post('/webhooks/ai')
      .set('Authorization', `Bearer ${token}`)
      .send(
        buildIngestionWebhookBody({
          event_id: 'evt-dedup-1',
          workspace_id: source.workspaceId,
          data: { source_id: source.id, status: 'ready', chunks: 5, error: null },
        }),
      );
    expect(failedAttempt.status).toBe(500);
    expect(failedAttempt.body).toEqual({ error: { code: 'INTERNAL_ERROR' } });
    expect((await findSourceRow(source.id))?.status).toBe('processing');

    // Retry with the same event_id succeeds now that DB is healthy.
    const retryAttempt = await request(app)
      .post('/webhooks/ai')
      .set('Authorization', `Bearer ${token}`)
      .send(
        buildIngestionWebhookBody({
          event_id: 'evt-dedup-1',
          workspace_id: source.workspaceId,
          data: { source_id: source.id, status: 'ready', chunks: 5, error: null },
        }),
      );
    expect(retryAttempt.status).toBe(204);
    expect((await findSourceRow(source.id))?.status).toBe('ready');

    // Manually flip row back to processing; re-delivering the same event_id must be ignored.
    await getDb()
      .update(knowledgeSources)
      .set({ status: 'processing' })
      .where(eq(knowledgeSources.id, source.id));

    const duplicateDelivery = await request(app)
      .post('/webhooks/ai')
      .set('Authorization', `Bearer ${token}`)
      .send(
        buildIngestionWebhookBody({
          event_id: 'evt-dedup-1',
          workspace_id: source.workspaceId,
          data: { source_id: source.id, status: 'ready', chunks: 5, error: null },
        }),
      );
    expect(duplicateDelivery.status).toBe(204);
    expect((await findSourceRow(source.id))?.status).toBe('processing');
  });

  it('accepts unknown future event types with 204 and logs a structured warning without payload leakage', async () => {
    const app = createApp();
    const token = getConfig().AI_IDENTITY_TOKEN;
    const warnSpy = vi.spyOn(getLogger(), 'warn');

    const res = await request(app)
      .post('/webhooks/ai')
      .set('Authorization', `Bearer ${token}`)
      .send({
        event_id: 'evt-future-1',
        ts: '2026-11-29T12:00:00+02:00',
        type: 'job.completed',
        workspace_id: 7,
        job_id: 'job-999',
        data: { secret_note: 'must-not-be-logged', result: 'ok' },
      });
    expect(res.status).toBe(204);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith(
      { eventId: 'evt-future-1', type: 'job.completed', workspaceId: 7 },
      'Ignoring unknown AI webhook event type',
    );
    expect(JSON.stringify(warnSpy.mock.calls)).not.toContain('must-not-be-logged');
  });

  it('wires AI_SERVICE_MODE=mock completion through createApp() to update DB status and cancel on purge', async () => {
    initConfig({
      ...getConfig(),
      AI_SERVICE_MODE: 'mock',
      AI_SERVICE_BASE_URL: undefined,
      BACKEND_IDENTITY_TOKEN: undefined,
    });

    createApp();

    const source1 = await seedWorkspaceAndSource({
      email: 'mock-1@acm.com',
      workspaceName: 'Mock WS 1',
      contentHash: '4'.repeat(64),
      status: 'processing',
      errorMessage: 'old_error',
    });
    const source2 = await seedWorkspaceAndSource({
      email: 'mock-2@acm.com',
      workspaceName: 'Mock WS 2',
      contentHash: '5'.repeat(64),
      status: 'processing',
    });

    vi.useFakeTimers();

    await dispatchKnowledgeSource({
      workspaceId: source1.workspaceId,
      sourceId: source1.id,
      type: 'url',
      ref: 'https://example.com/faq',
      name: 'Company FAQ',
      description: null,
    });
    await retryKnowledgeSourceIngestion({
      workspaceId: source2.workspaceId,
      sourceId: source2.id,
    });
    await purgeKnowledgeSource({
      workspaceId: source2.workspaceId,
      sourceId: source2.id,
    });

    await vi.advanceTimersByTimeAsync(MOCK_INGESTION_DELAY_MS);
    vi.useRealTimers();

    const row1 = await findSourceRow(source1.id);
    expect(row1?.status).toBe('ready');
    expect(row1?.errorMessage).toBeNull();

    const row2 = await findSourceRow(source2.id);
    expect(row2?.status).toBe('processing');
  });
});
