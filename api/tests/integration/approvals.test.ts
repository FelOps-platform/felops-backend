import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '@/app.js';
import { getDb } from '@/config/db.js';
import { agents, agentsActions, workspacesChannels } from '@/database/agents.js';
import { users } from '@/database/auth.js';
import { approvals, conversations } from '@/database/conversations.js';
import { workspaceActionSettings, workspacesIntegrations } from '@/database/integrations.js';
import { agentsKnowledgeSources, knowledgeSources } from '@/database/knowledge.js';
import { ACTION_CATALOG_VERSION, setActionCatalog } from '@/modules/actions/action-catalog.js';
import type { ActionCatalogEntry } from '@/modules/actions/action-catalog.js';
import { DEFAULT_AGENT_CONFIG_INSTRUCTIONS } from '@/modules/agents/agents.constants.js';
import type { LocalizedRecord } from '@/shared/locale.js';
import { makeTestActionEntry } from '../helpers/test-action-catalog.js';
import { createTestRuntime, initTestConfig, seedOwner, seedUser } from '../helpers/test-runtime.js';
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
  makeTestActionEntry({
    toolKey: 'shopify__cancel_order',
    integrationKey: 'shopify',
    integrationName: 'Shopify',
    category: 'ecommerce',
    sideEffect: 'write',
    translations: {
      en: { name: 'Cancel Order' },
      ar: { name: 'إلغاء الطلب' },
    },
  }),
];

const fetchMock = vi.fn();

describe('Client Approvals HTTP integration (/api/v1/workspaces/:workspaceId/.../approvals)', () => {
  let runtime: TestRuntime;
  let sourceCounter = 0;

  beforeAll(async () => {
    runtime = await createTestRuntime();
  });

  afterAll(async () => {
    await runtime.close();
  });

  beforeEach(async () => {
    sourceCounter = 0;
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    await runtime.reset();
    setActionCatalog(TEST_CATALOG);
  });

  async function seedAgentAndConversation(input: {
    workspaceId: number;
    agentName?: string;
    instructions?: string;
    channelName?: string;
  }) {
    const [agent] = await getDb()
      .insert(agents)
      .values({
        workspaceId: input.workspaceId,
        name: input.agentName ?? 'Support Agent',
        instructions: input.instructions ?? 'Help customers resolve order questions.',
      })
      .returning();

    const [channel] = await getDb()
      .insert(workspacesChannels)
      .values({
        workspaceId: input.workspaceId,
        channelType: 'widget',
        name: input.channelName ?? 'Web Widget',
        agentId: agent.id,
      })
      .returning();

    const [conversation] = await getDb()
      .insert(conversations)
      .values({
        workspaceId: input.workspaceId,
        agentId: agent.id,
        channelId: channel.id,
      })
      .returning();

    return { agent, conversation };
  }

  async function seedApproval(input: {
    id: string;
    workspaceId: number;
    agentId: number;
    conversationId: number;
    toolKey?: string;
    integrationKey?: string;
    params?: Record<string, unknown>;
    effectSummary?: LocalizedRecord<string>;
    status?: 'pending' | 'approved' | 'rejected';
    decidedBy?: number | null;
    note?: string | null;
    requestedAt?: Date;
    decidedAt?: Date | null;
  }) {
    const [row] = await getDb()
      .insert(approvals)
      .values({
        id: input.id,
        workspaceId: input.workspaceId,
        agentId: input.agentId,
        conversationId: input.conversationId,
        jobId: `job-${input.id.slice(0, 8)}`,
        toolKey: input.toolKey ?? 'shopify__refund_order',
        integrationKey: input.integrationKey ?? 'shopify',
        params: input.params ?? { orderId: '1042', amount: 250 },
        effectSummary: input.effectSummary ?? {
          en: 'Refund 250 for Shopify order 1042.',
          ar: 'استرداد 250 للطلب 1042 في Shopify.',
        },
        status: input.status ?? 'pending',
        decidedBy: input.decidedBy ?? null,
        note: input.note ?? null,
        requestedAt: input.requestedAt ?? new Date('2026-12-09T10:00:00.000Z'),
        decidedAt: input.decidedAt ?? null,
      })
      .returning();
    return row;
  }

  async function seedKnowledgeSource(input: {
    workspaceId: number;
    name: string;
    status: 'ready' | 'processing' | 'failed';
  }) {
    sourceCounter += 1;
    const [row] = await getDb()
      .insert(knowledgeSources)
      .values({
        workspaceId: input.workspaceId,
        sourceType: 'url',
        contentHash: String(sourceCounter).padStart(64, '0'),
        name: input.name,
        url: `https://example.test/doc-${sourceCounter}`,
        status: input.status,
      })
      .returning();
    return row;
  }

  async function findApprovalRow(approvalId: string) {
    const [row] = await getDb()
      .select()
      .from(approvals)
      .where(eq(approvals.id, approvalId))
      .limit(1);
    return row ?? null;
  }

  describe('auth, tenancy, not found, and validation', () => {
    it('enforces 401 auth and 404 workspace isolation on list and decide endpoints', async () => {
      const app = createApp();
      const ownerA = await seedOwner({ email: 'a@example.com', workspaceName: 'WS A' });
      const ownerB = await seedOwner({ email: 'b@example.com', workspaceName: 'WS B' });
      const { agent, conversation } = await seedAgentAndConversation({
        workspaceId: ownerA.workspace.id,
      });
      const approvalId = '550e8400-e29b-41d4-a716-446655440100';
      await seedApproval({
        id: approvalId,
        workspaceId: ownerA.workspace.id,
        agentId: agent.id,
        conversationId: conversation.id,
      });

      const unauthList = await request(app).get(
        `/api/v1/workspaces/${ownerA.workspace.id}/agents/${agent.id}/approvals`,
      );
      expect(unauthList.status, 'unauth list').toBe(401);
      expect(unauthList.body).toEqual({ error: { code: 'UNAUTHENTICATED' } });

      const unauthDecide = await request(app)
        .post(`/api/v1/workspaces/${ownerA.workspace.id}/approvals/${approvalId}/decision`)
        .send({ decision: 'approved' });
      expect(unauthDecide.status, 'unauth decide').toBe(401);
      expect(unauthDecide.body).toEqual({ error: { code: 'UNAUTHENTICATED' } });

      const otherList = await request(app)
        .get(`/api/v1/workspaces/${ownerA.workspace.id}/agents/${agent.id}/approvals`)
        .set('Authorization', `Bearer ${ownerB.token}`);
      expect(otherList.status, 'other owner list').toBe(404);
      expect(otherList.body).toEqual({
        error: { code: 'NOT_FOUND', details: [{ resource: 'workspace' }] },
      });

      const otherDecide = await request(app)
        .post(`/api/v1/workspaces/${ownerA.workspace.id}/approvals/${approvalId}/decision`)
        .set('Authorization', `Bearer ${ownerB.token}`)
        .send({ decision: 'approved' });
      expect(otherDecide.status, 'other owner decide').toBe(404);
      expect(otherDecide.body).toEqual({
        error: { code: 'NOT_FOUND', details: [{ resource: 'workspace' }] },
      });
    });

    it('returns 404 for missing agent/approval and 422 for invalid params, query, and body', async () => {
      const app = createApp();
      const ownerA = await seedOwner({ email: 'a@example.com', workspaceName: 'WS A' });
      const ownerB = await seedOwner({ email: 'b@example.com', workspaceName: 'WS B' });
      const { agent: agentA } = await seedAgentAndConversation({
        workspaceId: ownerA.workspace.id,
      });
      const { agent: agentB, conversation: convB } = await seedAgentAndConversation({
        workspaceId: ownerB.workspace.id,
      });
      const approvalInB = '550e8400-e29b-41d4-a716-446655440101';
      await seedApproval({
        id: approvalInB,
        workspaceId: ownerB.workspace.id,
        agentId: agentB.id,
        conversationId: convB.id,
      });

      const missingAgent = await request(app)
        .get(`/api/v1/workspaces/${ownerA.workspace.id}/agents/999999/approvals`)
        .set('Authorization', `Bearer ${ownerA.token}`);
      expect(missingAgent.status).toBe(404);
      expect(missingAgent.body).toEqual({
        error: { code: 'NOT_FOUND', details: [{ resource: 'agent' }] },
      });

      const missingApproval = await request(app)
        .post(
          `/api/v1/workspaces/${ownerA.workspace.id}/approvals/550e8400-e29b-41d4-a716-446655440999/decision`,
        )
        .set('Authorization', `Bearer ${ownerA.token}`)
        .send({ decision: 'approved' });
      expect(missingApproval.status).toBe(404);
      expect(missingApproval.body).toEqual({
        error: { code: 'NOT_FOUND', details: [{ resource: 'approval' }] },
      });

      // Cross-workspace approval accessed under ownerA's workspace returns 404 approval.
      const crossWsApproval = await request(app)
        .post(`/api/v1/workspaces/${ownerA.workspace.id}/approvals/${approvalInB}/decision`)
        .set('Authorization', `Bearer ${ownerA.token}`)
        .send({ decision: 'approved' });
      expect(crossWsApproval.status).toBe(404);
      expect(crossWsApproval.body).toEqual({
        error: { code: 'NOT_FOUND', details: [{ resource: 'approval' }] },
      });

      const badQuery = await request(app)
        .get(
          `/api/v1/workspaces/${ownerA.workspace.id}/agents/${agentA.id}/approvals?status=invalid`,
        )
        .set('Authorization', `Bearer ${ownerA.token}`);
      expect(badQuery.status).toBe(422);
      expect(badQuery.body.error.code).toBe('VALIDATION_ERROR');

      const badUuid = await request(app)
        .post(`/api/v1/workspaces/${ownerA.workspace.id}/approvals/not-a-uuid/decision`)
        .set('Authorization', `Bearer ${ownerA.token}`)
        .send({ decision: 'approved' });
      expect(badUuid.status).toBe(422);
      expect(badUuid.body.error.code).toBe('VALIDATION_ERROR');

      const badBody = await request(app)
        .post(
          `/api/v1/workspaces/${ownerA.workspace.id}/approvals/550e8400-e29b-41d4-a716-446655440102/decision`,
        )
        .set('Authorization', `Bearer ${ownerA.token}`)
        .send({ decision: 'pending', note: 'x'.repeat(1001), extra: true });
      expect(badBody.status).toBe(422);
      expect(badBody.body.error.code).toBe('VALIDATION_ERROR');
    });
  });

  describe('GET /api/v1/workspaces/:workspaceId/agents/:agentId/approvals', () => {
    it('filters pending vs decided/approved/rejected/all with exact sort order, pagination, and decider hydration', async () => {
      const app = createApp();
      const owner = await seedOwner({ name: 'Alice Owner', email: 'alice@example.com' });
      const deletedReviewer = await seedUser({
        name: 'Former Reviewer',
        email: 'former@example.com',
      });
      const { agent, conversation } = await seedAgentAndConversation({
        workspaceId: owner.workspace.id,
      });
      const { agent: otherAgent, conversation: otherConv } = await seedAgentAndConversation({
        workspaceId: owner.workspace.id,
        agentName: 'Other Agent',
        channelName: 'Other Widget',
      });

      const pOld = '550e8400-e29b-41d4-a716-446655440201';
      const pTieLow = '550e8400-e29b-41d4-a716-446655440202';
      const pTieHigh = '550e8400-e29b-41d4-a716-446655440203';
      const dEarlier = '550e8400-e29b-41d4-a716-446655440204';
      const dLater = '550e8400-e29b-41d4-a716-446655440205';
      const dDeletedUser = '550e8400-e29b-41d4-a716-446655440206';

      await seedApproval({
        id: pOld,
        workspaceId: owner.workspace.id,
        agentId: agent.id,
        conversationId: conversation.id,
        status: 'pending',
        requestedAt: new Date('2026-12-09T08:00:00.000Z'),
      });
      await seedApproval({
        id: pTieLow,
        workspaceId: owner.workspace.id,
        agentId: agent.id,
        conversationId: conversation.id,
        status: 'pending',
        requestedAt: new Date('2026-12-09T09:00:00.000Z'),
      });
      await seedApproval({
        id: pTieHigh,
        workspaceId: owner.workspace.id,
        agentId: agent.id,
        conversationId: conversation.id,
        status: 'pending',
        requestedAt: new Date('2026-12-09T09:00:00.000Z'),
      });
      await seedApproval({
        id: dEarlier,
        workspaceId: owner.workspace.id,
        agentId: agent.id,
        conversationId: conversation.id,
        status: 'approved',
        decidedBy: owner.user.id,
        note: 'Looks good',
        requestedAt: new Date('2026-12-09T07:00:00.000Z'),
        decidedAt: new Date('2026-12-09T10:00:00.000Z'),
      });
      await seedApproval({
        id: dLater,
        workspaceId: owner.workspace.id,
        agentId: agent.id,
        conversationId: conversation.id,
        status: 'rejected',
        decidedBy: owner.user.id,
        note: 'Exceeds policy',
        requestedAt: new Date('2026-12-09T06:00:00.000Z'),
        decidedAt: new Date('2026-12-09T11:00:00.000Z'),
      });
      await seedApproval({
        id: dDeletedUser,
        workspaceId: owner.workspace.id,
        agentId: agent.id,
        conversationId: conversation.id,
        status: 'approved',
        decidedBy: deletedReviewer.user.id,
        requestedAt: new Date('2026-12-09T07:30:00.000Z'),
        decidedAt: new Date('2026-12-09T10:00:00.000Z'),
      });
      // Approval belonging to another agent in the same workspace must be excluded.
      await seedApproval({
        id: '550e8400-e29b-41d4-a716-446655440209',
        workspaceId: owner.workspace.id,
        agentId: otherAgent.id,
        conversationId: otherConv.id,
        status: 'pending',
      });

      // Delete the second user to verify ON DELETE SET NULL -> decidedBy: null.
      await getDb().delete(users).where(eq(users.id, deletedReviewer.user.id));

      const pendingRes = await request(app)
        .get(
          `/api/v1/workspaces/${owner.workspace.id}/agents/${agent.id}/approvals?status=pending&page=1&limit=2`,
        )
        .set('Authorization', `Bearer ${owner.token}`);
      expect(pendingRes.status).toBe(200);
      expect(pendingRes.body.meta).toEqual({ page: 1, limit: 2, total: 3, totalPages: 2 });
      expect(pendingRes.body.data.map((item: { id: string }) => item.id)).toEqual([
        pTieHigh,
        pTieLow,
      ]);
      expect(pendingRes.body.data[0].decidedBy).toBeNull();
      expect(pendingRes.body.data[0].decidedAt).toBeNull();

      const decidedRes = await request(app)
        .get(`/api/v1/workspaces/${owner.workspace.id}/agents/${agent.id}/approvals?status=decided`)
        .set('Authorization', `Bearer ${owner.token}`);
      expect(decidedRes.status).toBe(200);
      expect(decidedRes.body.meta).toEqual({ page: 1, limit: 20, total: 3, totalPages: 1 });
      // Sorted by decidedAt DESC, then requestedAt DESC for the 10:00 tie (dDeletedUser 07:30 > dEarlier 07:00).
      expect(decidedRes.body.data.map((item: { id: string }) => item.id)).toEqual([
        dLater,
        dDeletedUser,
        dEarlier,
      ]);
      expect(decidedRes.body.data[0].decidedBy).toEqual({
        id: owner.user.id,
        name: 'Alice Owner',
      });
      expect(decidedRes.body.data[1].decidedBy).toBeNull();

      const rejectedRes = await request(app)
        .get(
          `/api/v1/workspaces/${owner.workspace.id}/agents/${agent.id}/approvals?status=rejected`,
        )
        .set('Authorization', `Bearer ${owner.token}`);
      expect(rejectedRes.status).toBe(200);
      expect(rejectedRes.body.data.map((item: { id: string }) => item.id)).toEqual([dLater]);

      const approvedRes = await request(app)
        .get(
          `/api/v1/workspaces/${owner.workspace.id}/agents/${agent.id}/approvals?status=approved`,
        )
        .set('Authorization', `Bearer ${owner.token}`);
      expect(approvedRes.status).toBe(200);
      expect(approvedRes.body.data.map((item: { id: string }) => item.id)).toEqual([
        dDeletedUser,
        dEarlier,
      ]);

      const allRes = await request(app)
        .get(`/api/v1/workspaces/${owner.workspace.id}/agents/${agent.id}/approvals`)
        .set('Authorization', `Bearer ${owner.token}`);
      expect(allRes.status).toBe(200);
      expect(allRes.body.meta.total).toBe(6);
    });

    it('localizes actionName and effectSummary via Accept-Language and returns null catalog labels for removed tools', async () => {
      const app = createApp();
      const owner = await seedOwner({ email: 'locale@example.com' });
      const { agent, conversation } = await seedAgentAndConversation({
        workspaceId: owner.workspace.id,
      });

      const knownId = '550e8400-e29b-41d4-a716-446655440301';
      const legacyId = '550e8400-e29b-41d4-a716-446655440302';

      await seedApproval({
        id: knownId,
        workspaceId: owner.workspace.id,
        agentId: agent.id,
        conversationId: conversation.id,
        toolKey: 'shopify__refund_order',
        integrationKey: 'shopify',
        requestedAt: new Date('2026-12-09T10:01:00.000Z'),
      });
      await seedApproval({
        id: legacyId,
        workspaceId: owner.workspace.id,
        agentId: agent.id,
        conversationId: conversation.id,
        toolKey: 'legacy__old_action',
        integrationKey: 'legacy',
        effectSummary: {
          en: 'Frozen English legacy summary',
          ar: 'ملخص عربي مجمد',
        },
        requestedAt: new Date('2026-12-09T10:00:00.000Z'),
      });

      const arRes = await request(app)
        .get(`/api/v1/workspaces/${owner.workspace.id}/agents/${agent.id}/approvals`)
        .set('Authorization', `Bearer ${owner.token}`)
        .set('Accept-Language', 'ar-EG, en;q=0.5');
      expect(arRes.status).toBe(200);
      expect(arRes.body.data[0]).toMatchObject({
        id: knownId,
        actionName: 'استرداد الطلب',
        integrationName: 'Shopify',
        effectSummary: 'استرداد 250 للطلب 1042 في Shopify.',
      });
      expect(arRes.body.data[1]).toMatchObject({
        id: legacyId,
        actionName: null,
        integrationName: null,
        effectSummary: 'ملخص عربي مجمد',
      });

      const fallbackRes = await request(app)
        .get(`/api/v1/workspaces/${owner.workspace.id}/agents/${agent.id}/approvals`)
        .set('Authorization', `Bearer ${owner.token}`)
        .set('Accept-Language', 'fr-FR');
      expect(fallbackRes.status).toBe(200);
      expect(fallbackRes.body.data[0]).toMatchObject({
        id: knownId,
        actionName: 'Refund Order',
        integrationName: 'Shopify',
        effectSummary: 'Refund 250 for Shopify order 1042.',
      });
      expect(fallbackRes.body.data[1]).toMatchObject({
        id: legacyId,
        actionName: null,
        integrationName: null,
        effectSummary: 'Frozen English legacy summary',
      });
    });
  });

  describe('POST /api/v1/workspaces/:workspaceId/approvals/:approvalId/decision', () => {
    it('approves and rejects pending approvals, forwards live filtered agent_config, normalizes blank notes, and supports AI_SERVICE_MODE=mock', async () => {
      const app = createApp();
      const owner = await seedOwner({ name: 'Mona Owner', email: 'mona@example.com' });
      const { agent, conversation } = await seedAgentAndConversation({
        workspaceId: owner.workspace.id,
        agentName: 'Customer Experience',
        instructions: 'Help customers resolve order questions.',
      });

      await getDb().insert(workspacesIntegrations).values({
        workspaceId: owner.workspace.id,
        integrationKey: 'shopify',
        externalAccountId: 'ext-shopify',
        encryptedCredentials: 'enc',
        status: 'connected',
      });
      await getDb().insert(workspaceActionSettings).values({
        workspaceId: owner.workspace.id,
        toolKey: 'shopify__cancel_order',
        enabled: false,
      });
      await getDb()
        .insert(agentsActions)
        .values([
          { agentId: agent.id, toolKey: 'shopify__get_order', requiresApproval: false },
          { agentId: agent.id, toolKey: 'shopify__refund_order', requiresApproval: true },
          { agentId: agent.id, toolKey: 'shopify__cancel_order', requiresApproval: true },
        ]);

      const readySource = await seedKnowledgeSource({
        workspaceId: owner.workspace.id,
        name: 'Refund Policy',
        status: 'ready',
      });
      const processingSource = await seedKnowledgeSource({
        workspaceId: owner.workspace.id,
        name: 'Pending Doc',
        status: 'processing',
      });
      await getDb()
        .insert(agentsKnowledgeSources)
        .values([
          { agentId: agent.id, sourceId: readySource.id },
          { agentId: agent.id, sourceId: processingSource.id },
        ]);

      const approveId = '550e8400-e29b-41d4-a716-446655440401';
      const rejectId = '550e8400-e29b-41d4-a716-446655440402';
      const mockId = '550e8400-e29b-41d4-a716-446655440403';
      await seedApproval({
        id: approveId,
        workspaceId: owner.workspace.id,
        agentId: agent.id,
        conversationId: conversation.id,
      });
      await seedApproval({
        id: rejectId,
        workspaceId: owner.workspace.id,
        agentId: agent.id,
        conversationId: conversation.id,
      });
      await seedApproval({
        id: mockId,
        workspaceId: owner.workspace.id,
        agentId: agent.id,
        conversationId: conversation.id,
      });

      fetchMock.mockResolvedValueOnce(
        new Response(JSON.stringify({ job_id: 'ai-job-approved-1' }), { status: 202 }),
      );

      const approveRes = await request(app)
        .post(`/api/v1/workspaces/${owner.workspace.id}/approvals/${approveId}/decision`)
        .set('Authorization', `Bearer ${owner.token}`)
        .send({ decision: 'approved', note: '  Verified with finance  ' });

      expect(approveRes.status).toBe(202);
      expect(approveRes.body.data).not.toHaveProperty('jobId');
      expect(approveRes.body.data).toMatchObject({
        id: approveId,
        agentId: agent.id,
        conversationId: conversation.id,
        toolKey: 'shopify__refund_order',
        actionName: 'Refund Order',
        integrationKey: 'shopify',
        integrationName: 'Shopify',
        status: 'approved',
        decidedBy: { id: owner.user.id, name: 'Mona Owner' },
        note: 'Verified with finance',
      });
      expect(approveRes.body.data.decidedAt).toEqual(expect.any(String));

      const [firstUrl, firstInit] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(firstUrl).toBe(
        `http://ai-service.test/workspaces/${owner.workspace.id}/approvals/${approveId}/decision`,
      );
      expect(JSON.parse(firstInit.body as string)).toEqual({
        decision: 'approved',
        approver_id: owner.user.id,
        note: 'Verified with finance',
        agent_config: {
          catalog_version: ACTION_CATALOG_VERSION,
          name: 'Customer Experience',
          instructions: {
            role: 'Help customers resolve order questions.',
            ...DEFAULT_AGENT_CONFIG_INSTRUCTIONS,
          },
          tools: [
            { tool_key: 'shopify__get_order', requires_approval: false },
            { tool_key: 'shopify__refund_order', requires_approval: true },
          ],
          knowledge_source_ids: [readySource.id],
        },
      });

      // Rejected with whitespace-only note -> normalized to null and omitted from outbound payload.
      fetchMock.mockResolvedValueOnce(
        new Response(JSON.stringify({ job_id: 'ai-job-rejected-1' }), { status: 202 }),
      );

      const rejectRes = await request(app)
        .post(`/api/v1/workspaces/${owner.workspace.id}/approvals/${rejectId}/decision`)
        .set('Authorization', `Bearer ${owner.token}`)
        .send({ decision: 'rejected', note: '    ' });

      expect(rejectRes.status).toBe(202);
      expect(rejectRes.body.data).not.toHaveProperty('jobId');
      expect(rejectRes.body.data.status).toBe('rejected');
      expect(rejectRes.body.data.note).toBeNull();
      const [, secondInit] = fetchMock.mock.calls[1] as [string, RequestInit];
      expect(JSON.parse(secondInit.body as string)).not.toHaveProperty('note');

      // AI_SERVICE_MODE=mock succeeds without calling fetch and returns the updated approval DTO.
      fetchMock.mockClear();
      initTestConfig({
        AI_SERVICE_MODE: 'mock',
        AI_SERVICE_BASE_URL: undefined,
        BACKEND_IDENTITY_TOKEN: undefined,
      });

      const mockRes = await request(app)
        .post(`/api/v1/workspaces/${owner.workspace.id}/approvals/${mockId}/decision`)
        .set('Authorization', `Bearer ${owner.token}`)
        .send({ decision: 'approved' });

      expect(mockRes.status).toBe(202);
      expect(mockRes.body.data).not.toHaveProperty('jobId');
      expect(mockRes.body.data.status).toBe('approved');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('rejects repeat and concurrent decisions with 409 ALREADY_DECIDED and dispatches to AI Service only once', async () => {
      const app = createApp();
      const owner = await seedOwner({ email: 'race@example.com' });
      const { agent, conversation } = await seedAgentAndConversation({
        workspaceId: owner.workspace.id,
      });
      const approvalId = '550e8400-e29b-41d4-a716-446655440501';
      await seedApproval({
        id: approvalId,
        workspaceId: owner.workspace.id,
        agentId: agent.id,
        conversationId: conversation.id,
      });

      fetchMock.mockImplementation(
        async () => new Response(JSON.stringify({ job_id: 'job-race-winner' }), { status: 202 }),
      );

      const [resA, resB] = await Promise.all([
        request(app)
          .post(`/api/v1/workspaces/${owner.workspace.id}/approvals/${approvalId}/decision`)
          .set('Authorization', `Bearer ${owner.token}`)
          .send({ decision: 'approved' }),
        request(app)
          .post(`/api/v1/workspaces/${owner.workspace.id}/approvals/${approvalId}/decision`)
          .set('Authorization', `Bearer ${owner.token}`)
          .send({ decision: 'rejected' }),
      ]);

      const statuses = [resA.status, resB.status].sort((a, b) => a - b);
      expect(statuses).toEqual([202, 409]);
      const conflictRes = resA.status === 409 ? resA : resB;
      expect(conflictRes.body).toEqual({ error: { code: 'ALREADY_DECIDED' } });
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // Sequential repeat decision also returns 409 ALREADY_DECIDED.
      const repeatRes = await request(app)
        .post(`/api/v1/workspaces/${owner.workspace.id}/approvals/${approvalId}/decision`)
        .set('Authorization', `Bearer ${owner.token}`)
        .send({ decision: 'approved' });
      expect(repeatRes.status).toBe(409);
      expect(repeatRes.body).toEqual({ error: { code: 'ALREADY_DECIDED' } });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('reverts claimed approval to pending on AI Service 502 and 503 failures so a retry succeeds', async () => {
      const app = createApp();
      const owner = await seedOwner({ email: 'revert@example.com' });
      const { agent, conversation } = await seedAgentAndConversation({
        workspaceId: owner.workspace.id,
      });
      const approvalId = '550e8400-e29b-41d4-a716-446655440601';
      await seedApproval({
        id: approvalId,
        workspaceId: owner.workspace.id,
        agentId: agent.id,
        conversationId: conversation.id,
      });

      // Upstream 503 reverts row back to pending.
      fetchMock.mockResolvedValueOnce(new Response('Service Unavailable', { status: 503 }));
      const res503 = await request(app)
        .post(`/api/v1/workspaces/${owner.workspace.id}/approvals/${approvalId}/decision`)
        .set('Authorization', `Bearer ${owner.token}`)
        .send({ decision: 'approved', note: 'First try' });
      expect(res503.status).toBe(503);
      expect(res503.body).toEqual({
        error: { code: 'UPSTREAM_UNAVAILABLE', details: [{ service: 'ai_service' }] },
      });

      const after503 = await findApprovalRow(approvalId);
      expect(after503?.status).toBe('pending');
      expect(after503?.decidedBy).toBeNull();
      expect(after503?.note).toBeNull();
      expect(after503?.decidedAt).toBeNull();

      // Upstream 502 also reverts row back to pending.
      fetchMock.mockResolvedValueOnce(new Response('not-json', { status: 202 }));
      const res502 = await request(app)
        .post(`/api/v1/workspaces/${owner.workspace.id}/approvals/${approvalId}/decision`)
        .set('Authorization', `Bearer ${owner.token}`)
        .send({ decision: 'rejected', note: 'Second try' });
      expect(res502.status).toBe(502);
      expect(res502.body).toEqual({ error: { code: 'UPSTREAM_INVALID_RESPONSE' } });

      const after502 = await findApprovalRow(approvalId);
      expect(after502?.status).toBe('pending');
      expect(after502?.decidedBy).toBeNull();
      expect(after502?.note).toBeNull();
      expect(after502?.decidedAt).toBeNull();

      // Subsequent retry succeeds cleanly.
      fetchMock.mockResolvedValueOnce(
        new Response(JSON.stringify({ job_id: 'job-retry-ok' }), { status: 202 }),
      );
      const retryRes = await request(app)
        .post(`/api/v1/workspaces/${owner.workspace.id}/approvals/${approvalId}/decision`)
        .set('Authorization', `Bearer ${owner.token}`)
        .send({ decision: 'approved', note: 'Retry succeeded' });
      expect(retryRes.status).toBe(202);
      expect(retryRes.body.data).not.toHaveProperty('jobId');
      expect(retryRes.body.data.status).toBe('approved');
      expect(retryRes.body.data.note).toBe('Retry succeeded');
    });
  });
});
