import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '@/app.js';
import { getDb } from '@/config/db.js';
import { agents, workspacesChannels } from '@/database/agents.js';
import { conversations, executions } from '@/database/conversations.js';
import { setActionCatalog } from '@/modules/actions/action-catalog.js';
import type { ActionCatalogEntry } from '@/modules/actions/action-catalog.js';
import { makeTestActionEntry } from '../helpers/test-action-catalog.js';
import { createTestRuntime, seedOwner } from '../helpers/test-runtime.js';
import type { TestRuntime } from '../helpers/test-runtime.js';

const TEST_CATALOG: readonly ActionCatalogEntry[] = [
  makeTestActionEntry({
    toolKey: 'shopify__get_order',
    integrationKey: 'shopify',
    integrationName: 'Shopify',
    category: 'ecommerce',
    sideEffect: 'read',
    translations: {
      en: { name: 'Retrieve Order' },
      ar: { name: 'استرجاع الطلب' },
    },
  }),
  makeTestActionEntry({
    toolKey: 'shopify__refund_order',
    integrationKey: 'shopify',
    integrationName: 'Shopify',
    category: 'ecommerce',
    sideEffect: 'write',
    translations: {
      en: { name: 'Refund Order' },
      ar: { name: 'استرداد الطلب' },
    },
  }),
];

describe('Client Execution History HTTP integration (/api/v1/workspaces/:workspaceId/.../executions)', () => {
  let runtime: TestRuntime;

  beforeAll(async () => {
    runtime = await createTestRuntime();
  });

  afterAll(async () => {
    await runtime.close();
  });

  beforeEach(async () => {
    await runtime.reset();
    setActionCatalog(TEST_CATALOG);
  });

  async function seedAgentAndConversation(input: {
    workspaceId: number;
    agentName: string;
    channelName: string;
  }) {
    const [agent] = await getDb()
      .insert(agents)
      .values({
        workspaceId: input.workspaceId,
        name: input.agentName,
        instructions: 'Help customers.',
      })
      .returning({ id: agents.id, name: agents.name });

    const [channel] = await getDb()
      .insert(workspacesChannels)
      .values({
        workspaceId: input.workspaceId,
        channelType: 'widget',
        name: input.channelName,
        agentId: agent.id,
      })
      .returning({ id: workspacesChannels.id });

    const [conversation] = await getDb()
      .insert(conversations)
      .values({
        workspaceId: input.workspaceId,
        agentId: agent.id,
        channelId: channel.id,
      })
      .returning({ id: conversations.id });

    return { agent, conversation };
  }

  async function seedExecution(input: {
    workspaceId: number;
    agentId: number;
    conversationId: number;
    integrationKey?: string;
    toolKey?: string;
    toolArguments?: Record<string, unknown>;
    idempotencyKey: string;
    status: 'running' | 'succeeded' | 'failed';
    result?: Record<string, unknown> | null;
    errorCode?: string | null;
    errorMessage?: string | null;
    retryable?: boolean | null;
    createdAt: Date;
    finishedAt?: Date | null;
  }) {
    const [row] = await getDb()
      .insert(executions)
      .values({
        workspaceId: input.workspaceId,
        agentId: input.agentId,
        conversationId: input.conversationId,
        integrationKey: input.integrationKey ?? 'shopify',
        toolKey: input.toolKey ?? 'shopify__get_order',
        toolArguments: input.toolArguments ?? { secretArg: 'DO_NOT_EXPOSE_ARG' },
        idempotencyKey: input.idempotencyKey,
        status: input.status,
        result: input.result ?? null,
        errorCode: input.errorCode ?? null,
        errorMessage: input.errorMessage ?? null,
        retryable: input.retryable ?? null,
        createdAt: input.createdAt,
        finishedAt: input.finishedAt ?? null,
      })
      .returning({ id: executions.id });

    return row.id;
  }

  describe('Auth and tenant isolation', () => {
    it('enforces 401 UNAUTHENTICATED, 404 workspace for non-owners, and 404 agent for missing or foreign agents', async () => {
      const app = createApp();
      const owner = await seedOwner({ email: 'owner@example.com' });
      const stranger = await seedOwner({ email: 'stranger@example.com' });

      const ownerSetup = await seedAgentAndConversation({
        workspaceId: owner.workspace.id,
        agentName: 'Owner Bot',
        channelName: 'Owner Channel',
      });
      const strangerSetup = await seedAgentAndConversation({
        workspaceId: stranger.workspace.id,
        agentName: 'Stranger Bot',
        channelName: 'Stranger Channel',
      });

      const paths = [
        `/api/v1/workspaces/${owner.workspace.id}/executions`,
        `/api/v1/workspaces/${owner.workspace.id}/agents/${ownerSetup.agent.id}/executions`,
      ];

      for (const path of paths) {
        const unauthRes = await request(app).get(path);
        expect(unauthRes.status, `unauth ${path}`).toBe(401);
        expect(unauthRes.body).toEqual({ error: { code: 'UNAUTHENTICATED' } });

        const nonOwnerRes = await request(app)
          .get(path)
          .set('Authorization', `Bearer ${stranger.token}`);
        expect(nonOwnerRes.status, `non-owner ${path}`).toBe(404);
        expect(nonOwnerRes.body).toEqual({
          error: { code: 'NOT_FOUND', details: [{ resource: 'workspace' }] },
        });
      }

      const missingAgentRes = await request(app)
        .get(`/api/v1/workspaces/${owner.workspace.id}/agents/999999/executions`)
        .set('Authorization', `Bearer ${owner.token}`);
      expect(missingAgentRes.status).toBe(404);
      expect(missingAgentRes.body).toEqual({
        error: { code: 'NOT_FOUND', details: [{ resource: 'agent' }] },
      });

      const foreignAgentRes = await request(app)
        .get(`/api/v1/workspaces/${owner.workspace.id}/agents/${strangerSetup.agent.id}/executions`)
        .set('Authorization', `Bearer ${owner.token}`);
      expect(foreignAgentRes.status).toBe(404);
      expect(foreignAgentRes.body).toEqual({
        error: { code: 'NOT_FOUND', details: [{ resource: 'agent' }] },
      });
    });
  });

  describe('Workspace and agent execution lists', () => {
    it('orders workspace executions newest first (createdAt DESC, id DESC), isolates tenants, and redacts raw payloads', async () => {
      const app = createApp();
      const owner = await seedOwner({ email: 'owner@example.com' });
      const otherOwner = await seedOwner({ email: 'other@example.com' });

      const setupA = await seedAgentAndConversation({
        workspaceId: owner.workspace.id,
        agentName: 'Support Bot',
        channelName: 'Channel A',
      });
      const setupB = await seedAgentAndConversation({
        workspaceId: owner.workspace.id,
        agentName: 'Billing Bot',
        channelName: 'Channel B',
      });
      const otherSetup = await seedAgentAndConversation({
        workspaceId: otherOwner.workspace.id,
        agentName: 'Foreign Bot',
        channelName: 'Foreign Channel',
      });

      const t1 = new Date('2026-12-09T10:00:00.000Z');
      const t2 = new Date('2026-12-09T10:05:00.000Z');
      const t2Finished = new Date('2026-12-09T10:05:02.000Z');

      const oldestId = await seedExecution({
        workspaceId: owner.workspace.id,
        agentId: setupA.agent.id,
        conversationId: setupA.conversation.id,
        toolKey: 'shopify__get_order',
        toolArguments: { customerToken: 'SECRET_ARG_VALUE_1' },
        idempotencyKey: 'SECRET_IDEMPOTENCY_KEY_1',
        status: 'running',
        createdAt: t1,
      });

      // Two rows with identical createdAt verify id DESC tie-breaking.
      const tieOlderId = await seedExecution({
        workspaceId: owner.workspace.id,
        agentId: setupA.agent.id,
        conversationId: setupA.conversation.id,
        toolKey: 'shopify__refund_order',
        toolArguments: { cardLast4: 'SECRET_ARG_VALUE_2' },
        idempotencyKey: 'SECRET_IDEMPOTENCY_KEY_2',
        status: 'failed',
        errorCode: 'PROVIDER_ERROR',
        errorMessage: 'Provider returned 500',
        retryable: true,
        createdAt: t2,
        finishedAt: t2Finished,
      });

      const tieNewerId = await seedExecution({
        workspaceId: owner.workspace.id,
        agentId: setupB.agent.id,
        conversationId: setupB.conversation.id,
        toolKey: 'shopify__get_order',
        toolArguments: { orderId: 'SECRET_ARG_VALUE_3' },
        idempotencyKey: 'SECRET_IDEMPOTENCY_KEY_3',
        status: 'succeeded',
        result: { customerEmail: 'SECRET_RESULT_VALUE_3' },
        createdAt: t2,
        finishedAt: t2Finished,
      });

      // Another workspace's execution must never appear.
      await seedExecution({
        workspaceId: otherOwner.workspace.id,
        agentId: otherSetup.agent.id,
        conversationId: otherSetup.conversation.id,
        idempotencyKey: 'foreign-idem',
        status: 'succeeded',
        createdAt: new Date('2026-12-09T11:00:00.000Z'),
        finishedAt: new Date('2026-12-09T11:00:01.000Z'),
      });

      const listRes = await request(app)
        .get(`/api/v1/workspaces/${owner.workspace.id}/executions`)
        .set('Authorization', `Bearer ${owner.token}`);

      expect(listRes.status).toBe(200);
      expect(listRes.body.meta).toEqual({ page: 1, limit: 20, total: 3, totalPages: 1 });
      expect(listRes.body.data.map((item: { id: number }) => item.id)).toEqual([
        tieNewerId,
        tieOlderId,
        oldestId,
      ]);
      expect(listRes.body.data[0]).toEqual({
        id: tieNewerId,
        agentId: setupB.agent.id,
        agentName: 'Billing Bot',
        conversationId: setupB.conversation.id,
        integrationKey: 'shopify',
        integrationName: 'Shopify',
        toolKey: 'shopify__get_order',
        actionName: 'Retrieve Order',
        status: 'succeeded',
        errorCode: null,
        errorMessage: null,
        retryable: null,
        createdAt: t2.toISOString(),
        finishedAt: t2Finished.toISOString(),
      });

      // Strict redaction: toolArguments, result, and idempotencyKey must never appear.
      for (const item of listRes.body.data as Array<Record<string, unknown>>) {
        expect(item).not.toHaveProperty('toolArguments');
        expect(item).not.toHaveProperty('result');
        expect(item).not.toHaveProperty('idempotencyKey');
      }
      const serialized = JSON.stringify(listRes.body);
      expect(serialized).not.toContain('SECRET_ARG_VALUE');
      expect(serialized).not.toContain('SECRET_RESULT_VALUE');
      expect(serialized).not.toContain('SECRET_IDEMPOTENCY_KEY');
    });

    it('paginates results, filters by status, and rejects invalid status with 422', async () => {
      const app = createApp();
      const owner = await seedOwner({ email: 'filter-owner@example.com' });
      const setup = await seedAgentAndConversation({
        workspaceId: owner.workspace.id,
        agentName: 'Support Bot',
        channelName: 'Channel A',
      });

      const runningId = await seedExecution({
        workspaceId: owner.workspace.id,
        agentId: setup.agent.id,
        conversationId: setup.conversation.id,
        idempotencyKey: 'idem-1',
        status: 'running',
        createdAt: new Date('2026-12-09T10:00:00.000Z'),
      });
      const failedId = await seedExecution({
        workspaceId: owner.workspace.id,
        agentId: setup.agent.id,
        conversationId: setup.conversation.id,
        idempotencyKey: 'idem-2',
        status: 'failed',
        errorCode: 'PROVIDER_ERROR',
        errorMessage: 'Provider returned 500',
        retryable: true,
        createdAt: new Date('2026-12-09T10:01:00.000Z'),
        finishedAt: new Date('2026-12-09T10:01:01.000Z'),
      });
      const succeededId = await seedExecution({
        workspaceId: owner.workspace.id,
        agentId: setup.agent.id,
        conversationId: setup.conversation.id,
        idempotencyKey: 'idem-3',
        status: 'succeeded',
        createdAt: new Date('2026-12-09T10:02:00.000Z'),
        finishedAt: new Date('2026-12-09T10:02:01.000Z'),
      });

      const page2 = await request(app)
        .get(`/api/v1/workspaces/${owner.workspace.id}/executions?page=2&limit=2`)
        .set('Authorization', `Bearer ${owner.token}`);
      expect(page2.status).toBe(200);
      expect(page2.body.meta).toEqual({ page: 2, limit: 2, total: 3, totalPages: 2 });
      expect(page2.body.data.map((item: { id: number }) => item.id)).toEqual([runningId]);

      for (const [status, expectedIds] of [
        ['running', [runningId]],
        ['failed', [failedId]],
        ['succeeded', [succeededId]],
        ['', [succeededId, failedId, runningId]],
      ] as const) {
        const filtered = await request(app)
          .get(`/api/v1/workspaces/${owner.workspace.id}/executions`)
          .query({ status })
          .set('Authorization', `Bearer ${owner.token}`);
        expect(filtered.status, `status=${status}`).toBe(200);
        expect(
          filtered.body.data.map((item: { id: number }) => item.id),
          `status=${status}`,
        ).toEqual(expectedIds);
      }

      const invalidStatus = await request(app)
        .get(`/api/v1/workspaces/${owner.workspace.id}/executions?status=bogus`)
        .set('Authorization', `Bearer ${owner.token}`);
      expect(invalidStatus.status).toBe(422);
      expect(invalidStatus.body).toEqual({
        error: {
          code: 'VALIDATION_ERROR',
          details: [{ field: 'status', code: 'invalid_value' }],
        },
      });
    });

    it('scopes the agent execution history route to the requested agent only', async () => {
      const app = createApp();
      const owner = await seedOwner({ email: 'agent-scope@example.com' });
      const setupA = await seedAgentAndConversation({
        workspaceId: owner.workspace.id,
        agentName: 'Support Bot',
        channelName: 'Channel A',
      });
      const setupB = await seedAgentAndConversation({
        workspaceId: owner.workspace.id,
        agentName: 'Billing Bot',
        channelName: 'Channel B',
      });

      const agentA1 = await seedExecution({
        workspaceId: owner.workspace.id,
        agentId: setupA.agent.id,
        conversationId: setupA.conversation.id,
        idempotencyKey: 'idem-a1',
        status: 'running',
        createdAt: new Date('2026-12-09T10:00:00.000Z'),
      });
      const agentA2 = await seedExecution({
        workspaceId: owner.workspace.id,
        agentId: setupA.agent.id,
        conversationId: setupA.conversation.id,
        idempotencyKey: 'idem-a2',
        status: 'failed',
        createdAt: new Date('2026-12-09T10:01:00.000Z'),
        finishedAt: new Date('2026-12-09T10:01:01.000Z'),
      });
      await seedExecution({
        workspaceId: owner.workspace.id,
        agentId: setupB.agent.id,
        conversationId: setupB.conversation.id,
        idempotencyKey: 'idem-b1',
        status: 'succeeded',
        createdAt: new Date('2026-12-09T10:02:00.000Z'),
        finishedAt: new Date('2026-12-09T10:02:01.000Z'),
      });

      const agentListRes = await request(app)
        .get(`/api/v1/workspaces/${owner.workspace.id}/agents/${setupA.agent.id}/executions`)
        .set('Authorization', `Bearer ${owner.token}`);

      expect(agentListRes.status).toBe(200);
      expect(agentListRes.body.meta).toEqual({ page: 1, limit: 20, total: 2, totalPages: 1 });
      expect(agentListRes.body.data.map((item: { id: number }) => item.id)).toEqual([
        agentA2,
        agentA1,
      ]);
    });

    it('localizes actionName via Accept-Language (en/ar/fallback) and returns null labels for removed catalog tools', async () => {
      const app = createApp();
      const owner = await seedOwner({ email: 'locale@example.com' });
      const setup = await seedAgentAndConversation({
        workspaceId: owner.workspace.id,
        agentName: 'Locale Bot',
        channelName: 'Locale Channel',
      });

      const t1 = new Date('2026-12-09T10:00:00.000Z');
      const t2 = new Date('2026-12-09T10:01:00.000Z');

      await seedExecution({
        workspaceId: owner.workspace.id,
        agentId: setup.agent.id,
        conversationId: setup.conversation.id,
        integrationKey: 'legacy_provider',
        toolKey: 'legacy_provider__removed_action',
        idempotencyKey: 'idem-removed',
        status: 'succeeded',
        createdAt: t1,
        finishedAt: t1,
      });

      await seedExecution({
        workspaceId: owner.workspace.id,
        agentId: setup.agent.id,
        conversationId: setup.conversation.id,
        integrationKey: 'shopify',
        toolKey: 'shopify__get_order',
        idempotencyKey: 'idem-active',
        status: 'succeeded',
        createdAt: t2,
        finishedAt: t2,
      });

      const arRes = await request(app)
        .get(`/api/v1/workspaces/${owner.workspace.id}/agents/${setup.agent.id}/executions`)
        .set('Authorization', `Bearer ${owner.token}`)
        .set('Accept-Language', 'ar-EG,en;q=0.5');

      expect(arRes.status).toBe(200);
      expect(arRes.body.data).toEqual([
        expect.objectContaining({
          toolKey: 'shopify__get_order',
          integrationName: 'Shopify',
          actionName: 'استرجاع الطلب',
        }),
        expect.objectContaining({
          toolKey: 'legacy_provider__removed_action',
          integrationName: null,
          actionName: null,
        }),
      ]);

      // Unsupported locale falls back to English.
      const frRes = await request(app)
        .get(`/api/v1/workspaces/${owner.workspace.id}/executions`)
        .set('Authorization', `Bearer ${owner.token}`)
        .set('Accept-Language', 'fr-FR');

      expect(frRes.status).toBe(200);
      expect(frRes.body.data[0]).toMatchObject({
        toolKey: 'shopify__get_order',
        integrationName: 'Shopify',
        actionName: 'Retrieve Order',
      });
    });

    it('returns empty data and totalPages 0 when workspace has no executions', async () => {
      const app = createApp();
      const owner = await seedOwner({ email: 'empty@example.com' });

      const res = await request(app)
        .get(`/api/v1/workspaces/${owner.workspace.id}/executions`)
        .set('Authorization', `Bearer ${owner.token}`);

      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        data: [],
        meta: { page: 1, limit: 20, total: 0, totalPages: 0 },
      });
    });
  });
});
