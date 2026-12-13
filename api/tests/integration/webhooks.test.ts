import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '@/app.js';
import { getDb } from '@/config/db.js';
import { getConfig } from '@/config/env.js';
import { getLogger } from '@/config/logger.js';
import { agents, workspacesChannels } from '@/database/agents.js';
import { approvals, conversations, executions } from '@/database/conversations.js';
import { knowledgeSources } from '@/database/knowledge.js';
import { processedWebhookEvents } from '@/database/webhooks.js';
import {
  dispatchKnowledgeSource,
  retryKnowledgeSourceIngestion,
} from '@/infra/ai-service/knowledge/knowledge-client.js';
import {
  MOCK_INGESTION_DELAY_MS,
  registerMockIngestionCompletionHandler,
} from '@/infra/ai-service/knowledge/knowledge-mock-client.js';
import { setActionCatalog } from '@/modules/actions/action-catalog.js';
import * as knowledgeRepository from '@/modules/knowledge/knowledge.repository.js';
import { applyIngestionStatusUpdate } from '@/modules/knowledge/knowledge.service.js';
import { makeTestActionEntry } from '../helpers/test-action-catalog.js';
import { createTestRuntime, initTestConfig, seedOwner } from '../helpers/test-runtime.js';
import type { TestRuntime } from '../helpers/test-runtime.js';

interface SeededSource {
  id: number;
  workspaceId: number;
}

async function seedKnowledgeSource(input: {
  email: string;
  workspaceName: string;
  contentHash: string;
  status?: 'processing' | 'ready' | 'failed';
  errorMessage?: string | null;
}): Promise<SeededSource> {
  const { user, workspace } = await seedOwner({
    name: 'Owner',
    email: input.email,
    workspaceName: input.workspaceName,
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
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('rejects missing, malformed, and mismatched AI_IDENTITY_TOKEN bearer credentials with 401', async () => {
    const app = createApp();
    const validToken = getConfig().AI_IDENTITY_TOKEN;
    const sameLengthMismatch = `${validToken.slice(0, -1)}${validToken.endsWith('x') ? 'y' : 'x'}`;
    const payload = buildIngestionWebhookBody({
      workspace_id: 1,
      data: { source_id: 1, status: 'ready' },
    });

    const cases: Array<[string, string | undefined]> = [
      ['missing header', undefined],
      ['wrong scheme', `Basic ${validToken}`],
      ['empty bearer token', 'Bearer    '],
      ['different-length token', 'Bearer short-wrong-token'],
      ['same-length wrong token', `Bearer ${sameLengthMismatch}`],
    ];

    for (const [label, authHeader] of cases) {
      const req = request(app).post('/webhooks/ai');
      if (authHeader !== undefined) {
        req.set('Authorization', authHeader);
      }
      const res = await req.send(payload);
      expect(res.status, label).toBe(401);
      expect(res.body, label).toEqual({ error: { code: 'UNAUTHENTICATED' } });
    }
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

    const sourceA = await seedKnowledgeSource({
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

    const sourceB = await seedKnowledgeSource({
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

    const readySource = await seedKnowledgeSource({
      email: 'ready@acm.com',
      workspaceName: 'Ready WS',
      contentHash: 'c'.repeat(64),
      status: 'ready',
      errorMessage: null,
    });
    const failedSource = await seedKnowledgeSource({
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

    // Late failed webhook must also not overwrite an already-ready source.
    const lateFailedRes = await request(app)
      .post('/webhooks/ai')
      .set('Authorization', `Bearer ${token}`)
      .send(
        buildIngestionWebhookBody({
          event_id: 'evt-late-failed-on-ready',
          workspace_id: readySource.workspaceId,
          data: {
            source_id: readySource.id,
            status: 'failed',
            chunks: 0,
            error: 'late_timeout',
          },
        }),
      );
    expect(lateFailedRes.status).toBe(204);
    const readyAfterLateFailed = await findSourceRow(readySource.id);
    expect(readyAfterLateFailed?.status).toBe('ready');
    expect(readyAfterLateFailed?.errorMessage).toBeNull();
  });

  it('returns 204 for deleted/missing sources and enforces workspace tenant isolation', async () => {
    const app = createApp();
    const token = getConfig().AI_IDENTITY_TOKEN;

    const sourceA = await seedKnowledgeSource({
      email: 'tenant-a@acm.com',
      workspaceName: 'Tenant A',
      contentHash: '1'.repeat(64),
      status: 'processing',
    });
    const sourceB = await seedKnowledgeSource({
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

    const source = await seedKnowledgeSource({
      email: 'dedup@acm.com',
      workspaceName: 'Dedup WS',
      contentHash: '3'.repeat(64),
      status: 'processing',
    });

    // Simulate transient DB failure inside the transaction: event_id claim must roll back.
    vi.spyOn(knowledgeRepository, 'updateKnowledgeSourceIngestionStatus').mockRejectedValueOnce(
      new Error('transient database outage'),
    );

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
    const claimedAfterRollback = await getDb()
      .select()
      .from(processedWebhookEvents)
      .where(eq(processedWebhookEvents.eventId, 'evt-dedup-1'));
    expect(claimedAfterRollback).toHaveLength(0);

    // Retry with the same event_id succeeds and persists the event_id durably.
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
    const claimedAfterCommit = await getDb()
      .select()
      .from(processedWebhookEvents)
      .where(eq(processedWebhookEvents.eventId, 'evt-dedup-1'));
    expect(claimedAfterCommit).toHaveLength(1);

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

  it('applies AI_SERVICE_MODE=mock completion callback to update DB status on dispatch and retry', async () => {
    initTestConfig({
      AI_SERVICE_MODE: 'mock',
      AI_SERVICE_BASE_URL: undefined,
      BACKEND_IDENTITY_TOKEN: undefined,
    });

    registerMockIngestionCompletionHandler((event) =>
      applyIngestionStatusUpdate({
        workspaceId: event.workspaceId,
        sourceId: event.sourceId,
        status: event.status,
        error: event.error,
      }),
    );

    const source1 = await seedKnowledgeSource({
      email: 'mock-1@acm.com',
      workspaceName: 'Mock WS 1',
      contentHash: '4'.repeat(64),
      status: 'processing',
      errorMessage: 'old_error',
    });
    const source2 = await seedKnowledgeSource({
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

    await vi.advanceTimersByTimeAsync(MOCK_INGESTION_DELAY_MS);
    vi.useRealTimers();

    const row1 = await findSourceRow(source1.id);
    expect(row1?.status).toBe('ready');
    expect(row1?.errorMessage).toBeNull();

    const row2 = await findSourceRow(source2.id);
    expect(row2?.status).toBe('ready');
    expect(row2?.errorMessage).toBeNull();
  });

  describe('approval.required and approval.resolved webhooks', () => {
    async function seedAgentConversation(input: { email: string; workspaceName: string }) {
      const owner = await seedOwner({
        name: 'Workspace Owner',
        email: input.email,
        workspaceName: input.workspaceName,
      });
      const [agent] = await getDb()
        .insert(agents)
        .values({
          workspaceId: owner.workspace.id,
          name: 'Support Agent',
          instructions: 'Help customers.',
        })
        .returning();
      const [channel] = await getDb()
        .insert(workspacesChannels)
        .values({
          workspaceId: owner.workspace.id,
          channelType: 'widget',
          name: 'Web Widget',
          agentId: agent.id,
        })
        .returning();
      const [conversation] = await getDb()
        .insert(conversations)
        .values({
          workspaceId: owner.workspace.id,
          agentId: agent.id,
          channelId: channel.id,
        })
        .returning();
      return { owner, agent, conversation };
    }

    async function findApprovalRow(approvalId: string) {
      const [row] = await getDb()
        .select()
        .from(approvals)
        .where(eq(approvals.id, approvalId))
        .limit(1);
      return row ?? null;
    }

    it('records pending approval with frozen localized template summary, no execution row, and deduplicates by event_id and approval_id', async () => {
      const app = createApp();
      const token = getConfig().AI_IDENTITY_TOKEN;
      const { owner, agent, conversation } = await seedAgentConversation({
        email: 'approval-req@acm.com',
        workspaceName: 'Approvals WS',
      });

      setActionCatalog([
        makeTestActionEntry({
          toolKey: 'shopify__refund_order',
          integrationKey: 'shopify',
          integrationName: 'Shopify',
          sideEffect: 'write',
          translations: {
            en: {
              name: 'Refund Order',
              effectSummaryTemplate:
                'Refund {{amount}} for Shopify order {orderId} (notify={notify}, meta={{meta}}, missing={missing}).',
            },
            ar: {
              name: 'استرداد الطلب',
              effectSummaryTemplate: 'استرداد {{amount}} للطلب {orderId} (إشعار={notify}).',
            },
          },
        }),
      ]);

      const approvalId = '550e8400-e29b-41d4-a716-446655440001';
      const payload = {
        event_id: 'evt-approval-req-1',
        ts: '2026-12-09T10:00:00.000Z',
        type: 'approval.required',
        workspace_id: owner.workspace.id,
        agent_id: agent.id,
        conversation_id: conversation.id,
        job_id: 'job-approval-1',
        data: {
          approval_id: approvalId,
          tool_key: 'shopify__refund_order',
          integration_key: 'shopify',
          params: {
            orderId: '1042',
            amount: 250,
            notify: true,
            meta: { reason: 'damaged' },
          },
          effect_summary: 'Fallback summary ignored when catalog entry exists',
        },
      };

      const res = await request(app)
        .post('/webhooks/ai')
        .set('Authorization', `Bearer ${token}`)
        .send(payload);
      expect(res.status).toBe(204);

      const stored = await findApprovalRow(approvalId);
      expect(stored).not.toBeNull();
      expect(stored?.status).toBe('pending');
      expect(stored?.jobId).toBe('job-approval-1');
      expect(stored?.decidedBy).toBeNull();
      expect(stored?.decidedAt).toBeNull();
      expect(stored?.note).toBeNull();
      expect(stored?.params).toEqual(payload.data.params);
      expect(stored?.effectSummary).toEqual({
        en: 'Refund 250 for Shopify order 1042 (notify=true, meta={"reason":"damaged"}, missing={missing}).',
        ar: 'استرداد 250 للطلب 1042 (إشعار=true).',
      });

      const executionRows = await getDb().select().from(executions);
      expect(executionRows).toHaveLength(0);

      // Re-delivery with a new event_id but the same approval_id is safely ignored via ON CONFLICT DO NOTHING.
      const dupApprovalRes = await request(app)
        .post('/webhooks/ai')
        .set('Authorization', `Bearer ${token}`)
        .send({
          ...payload,
          event_id: 'evt-approval-req-2',
          job_id: 'job-approval-overwrite-attempt',
        });
      expect(dupApprovalRes.status).toBe(204);
      expect((await findApprovalRow(approvalId))?.jobId).toBe('job-approval-1');
    });

    it('falls back to webhook effect_summary or tool_key when tool is absent from catalog', async () => {
      const app = createApp();
      const token = getConfig().AI_IDENTITY_TOKEN;
      const { owner, agent, conversation } = await seedAgentConversation({
        email: 'approval-fallback@acm.com',
        workspaceName: 'Fallback WS',
      });

      const withSummaryId = '550e8400-e29b-41d4-a716-446655440002';
      const withoutSummaryId = '550e8400-e29b-41d4-a716-446655440003';

      const res1 = await request(app)
        .post('/webhooks/ai')
        .set('Authorization', `Bearer ${token}`)
        .send({
          event_id: 'evt-fallback-1',
          ts: '2026-12-09T10:01:00.000Z',
          type: 'approval.required',
          workspace_id: owner.workspace.id,
          agent_id: agent.id,
          conversation_id: conversation.id,
          job_id: 'job-fb-1',
          data: {
            approval_id: withSummaryId,
            tool_key: 'legacy__send_invoice',
            integration_key: 'legacy',
            params: { amount: 99 },
            effect_summary: 'Send invoice for 99.',
          },
        });
      expect(res1.status).toBe(204);
      expect((await findApprovalRow(withSummaryId))?.effectSummary).toEqual({
        en: 'Send invoice for 99.',
        ar: 'Send invoice for 99.',
      });

      const res2 = await request(app)
        .post('/webhooks/ai')
        .set('Authorization', `Bearer ${token}`)
        .send({
          event_id: 'evt-fallback-2',
          ts: '2026-12-09T10:02:00.000Z',
          type: 'approval.required',
          workspace_id: owner.workspace.id,
          agent_id: agent.id,
          conversation_id: conversation.id,
          job_id: 'job-fb-2',
          data: {
            approval_id: withoutSummaryId,
            tool_key: 'legacy__archive_record',
            integration_key: 'legacy',
            params: {},
          },
        });
      expect(res2.status).toBe(204);
      expect((await findApprovalRow(withoutSummaryId))?.effectSummary).toEqual({
        en: 'legacy__archive_record',
        ar: 'legacy__archive_record',
      });
    });

    it('returns 204 and logs a safe warning without params when conversation is missing or cross-tenant', async () => {
      const app = createApp();
      const token = getConfig().AI_IDENTITY_TOKEN;
      const warnSpy = vi.spyOn(getLogger(), 'warn');

      const tenantA = await seedAgentConversation({
        email: 'approval-a@acm.com',
        workspaceName: 'Tenant A',
      });
      const tenantB = await seedAgentConversation({
        email: 'approval-b@acm.com',
        workspaceName: 'Tenant B',
      });

      const approvalId = '550e8400-e29b-41d4-a716-446655440004';
      const res = await request(app)
        .post('/webhooks/ai')
        .set('Authorization', `Bearer ${token}`)
        .send({
          event_id: 'evt-missing-conv-1',
          ts: '2026-12-09T10:03:00.000Z',
          type: 'approval.required',
          workspace_id: tenantA.owner.workspace.id,
          agent_id: tenantA.agent.id,
          conversation_id: tenantB.conversation.id,
          job_id: 'job-missing-conv',
          data: {
            approval_id: approvalId,
            tool_key: 'shopify__refund_order',
            integration_key: 'shopify',
            params: { customerEmail: 'pii@secret.example' },
          },
        });
      expect(res.status).toBe(204);
      expect(await findApprovalRow(approvalId)).toBeNull();
      expect(warnSpy).toHaveBeenCalledWith(
        {
          eventId: 'evt-missing-conv-1',
          workspaceId: tenantA.owner.workspace.id,
          agentId: tenantA.agent.id,
          conversationId: tenantB.conversation.id,
          approvalId,
        },
        'Ignoring approval.required webhook for missing conversation',
      );
      expect(JSON.stringify(warnSpy.mock.calls)).not.toContain('pii@secret.example');
    });

    it('returns 422 VALIDATION_ERROR on malformed approval.required and approval.resolved payloads', async () => {
      const app = createApp();
      const token = getConfig().AI_IDENTITY_TOKEN;

      const badRequired = await request(app)
        .post('/webhooks/ai')
        .set('Authorization', `Bearer ${token}`)
        .send({
          event_id: 'evt-bad-req',
          ts: '2026-12-09T10:00:00.000Z',
          type: 'approval.required',
          workspace_id: 1,
          job_id: 'j'.repeat(65),
          data: {
            approval_id: 'not-a-uuid',
            tool_key: '',
            integration_key: 'shopify',
            params: {},
            effect_summary: '   ',
            extra: true,
          },
        });
      expect(badRequired.status).toBe(422);
      expect(badRequired.body.error.code).toBe('VALIDATION_ERROR');
      const reqFields = (badRequired.body.error.details as Array<{ field: string }>).map(
        (d) => d.field,
      );
      expect(reqFields).toEqual(
        expect.arrayContaining([
          'agent_id',
          'conversation_id',
          'job_id',
          'data.approval_id',
          'data.tool_key',
          'data.effect_summary',
          'data',
        ]),
      );

      const badResolved = await request(app)
        .post('/webhooks/ai')
        .set('Authorization', `Bearer ${token}`)
        .send({
          event_id: 'evt-bad-res',
          ts: '2026-12-09T10:00:00.000Z',
          type: 'approval.resolved',
          workspace_id: 1,
          data: {
            approval_id: 'invalid',
            decision: 'pending',
          },
        });
      expect(badResolved.status).toBe(422);
      expect(badResolved.body.error.code).toBe('VALIDATION_ERROR');
      const resFields = (badResolved.body.error.details as Array<{ field: string }>).map(
        (d) => d.field,
      );
      expect(resFields).toEqual(expect.arrayContaining(['data.approval_id', 'data.decision']));
    });

    it('reconciles pending approval on approval.resolved, handles deleted approver safely, preserves already-decided rows, and enforces workspace isolation', async () => {
      const app = createApp();
      const token = getConfig().AI_IDENTITY_TOKEN;
      const tenantA = await seedAgentConversation({
        email: 'resolve-a@acm.com',
        workspaceName: 'Resolve WS A',
      });
      const tenantB = await seedAgentConversation({
        email: 'resolve-b@acm.com',
        workspaceName: 'Resolve WS B',
      });

      const pendingWithUserId = '550e8400-e29b-41d4-a716-446655440010';
      const pendingDeletedUserId = '550e8400-e29b-41d4-a716-446655440011';
      const alreadyDecidedId = '550e8400-e29b-41d4-a716-446655440012';
      const otherTenantPendingId = '550e8400-e29b-41d4-a716-446655440013';
      const originalDecidedAt = new Date('2026-12-09T09:00:00.000Z');

      await getDb()
        .insert(approvals)
        .values([
          {
            id: pendingWithUserId,
            workspaceId: tenantA.owner.workspace.id,
            agentId: tenantA.agent.id,
            conversationId: tenantA.conversation.id,
            jobId: 'job-1',
            toolKey: 'shopify__refund_order',
            integrationKey: 'shopify',
            params: {},
            effectSummary: { en: 'Refund', ar: 'استرداد' },
            status: 'pending',
          },
          {
            id: pendingDeletedUserId,
            workspaceId: tenantA.owner.workspace.id,
            agentId: tenantA.agent.id,
            conversationId: tenantA.conversation.id,
            jobId: 'job-2',
            toolKey: 'shopify__refund_order',
            integrationKey: 'shopify',
            params: {},
            effectSummary: { en: 'Refund', ar: 'استرداد' },
            status: 'pending',
          },
          {
            id: alreadyDecidedId,
            workspaceId: tenantA.owner.workspace.id,
            agentId: tenantA.agent.id,
            conversationId: tenantA.conversation.id,
            jobId: 'job-3',
            toolKey: 'shopify__refund_order',
            integrationKey: 'shopify',
            params: {},
            effectSummary: { en: 'Refund', ar: 'استرداد' },
            status: 'approved',
            decidedBy: tenantA.owner.user.id,
            note: 'Approved by owner',
            decidedAt: originalDecidedAt,
          },
          {
            id: otherTenantPendingId,
            workspaceId: tenantB.owner.workspace.id,
            agentId: tenantB.agent.id,
            conversationId: tenantB.conversation.id,
            jobId: 'job-4',
            toolKey: 'shopify__refund_order',
            integrationKey: 'shopify',
            params: {},
            effectSummary: { en: 'Refund', ar: 'استرداد' },
            status: 'pending',
          },
        ]);

      // Reconcile pending approval with existing user.
      const res1 = await request(app)
        .post('/webhooks/ai')
        .set('Authorization', `Bearer ${token}`)
        .send({
          event_id: 'evt-res-1',
          ts: '2026-12-09T11:00:00.000Z',
          type: 'approval.resolved',
          workspace_id: tenantA.owner.workspace.id,
          data: {
            approval_id: pendingWithUserId,
            decision: 'approved',
            approver_id: tenantA.owner.user.id,
          },
        });
      expect(res1.status).toBe(204);
      const resolvedRow = await findApprovalRow(pendingWithUserId);
      expect(resolvedRow?.status).toBe('approved');
      expect(resolvedRow?.decidedBy).toBe(tenantA.owner.user.id);
      expect(resolvedRow?.decidedAt?.toISOString()).toBe('2026-12-09T11:00:00.000Z');
      expect(resolvedRow?.note).toBeNull();

      // Reconcile pending approval when approver_id no longer exists -> decidedBy stays null.
      const res2 = await request(app)
        .post('/webhooks/ai')
        .set('Authorization', `Bearer ${token}`)
        .send({
          event_id: 'evt-res-2',
          ts: '2026-12-09T11:05:00.000Z',
          type: 'approval.resolved',
          workspace_id: tenantA.owner.workspace.id,
          data: {
            approval_id: pendingDeletedUserId,
            decision: 'rejected',
            approver_id: 999_999,
          },
        });
      expect(res2.status).toBe(204);
      const deletedUserRow = await findApprovalRow(pendingDeletedUserId);
      expect(deletedUserRow?.status).toBe('rejected');
      expect(deletedUserRow?.decidedBy).toBeNull();
      expect(deletedUserRow?.decidedAt?.toISOString()).toBe('2026-12-09T11:05:00.000Z');

      // Already-decided row must NOT be overwritten (status, note, decidedBy, decidedAt stay intact).
      const res3 = await request(app)
        .post('/webhooks/ai')
        .set('Authorization', `Bearer ${token}`)
        .send({
          event_id: 'evt-res-3',
          ts: '2026-12-09T11:10:00.000Z',
          type: 'approval.resolved',
          workspace_id: tenantA.owner.workspace.id,
          data: {
            approval_id: alreadyDecidedId,
            decision: 'rejected',
            approver_id: null,
          },
        });
      expect(res3.status).toBe(204);
      const intactRow = await findApprovalRow(alreadyDecidedId);
      expect(intactRow?.status).toBe('approved');
      expect(intactRow?.decidedBy).toBe(tenantA.owner.user.id);
      expect(intactRow?.note).toBe('Approved by owner');
      expect(intactRow?.decidedAt?.toISOString()).toBe(originalDecidedAt.toISOString());

      // Cross-workspace webhook targeting tenant B's approval must NOT modify tenant B's row.
      const res4 = await request(app)
        .post('/webhooks/ai')
        .set('Authorization', `Bearer ${token}`)
        .send({
          event_id: 'evt-res-4',
          ts: '2026-12-09T11:15:00.000Z',
          type: 'approval.resolved',
          workspace_id: tenantA.owner.workspace.id,
          data: {
            approval_id: otherTenantPendingId,
            decision: 'approved',
            approver_id: tenantA.owner.user.id,
          },
        });
      expect(res4.status).toBe(204);
      expect((await findApprovalRow(otherTenantPendingId))?.status).toBe('pending');
    });
  });
});
