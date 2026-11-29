import { and, eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '@/app.js';
import { getDb } from '@/config/db.js';
import { agents, agentsActions, workspacesChannels } from '@/database/agents.js';
import { approvals, conversations, executions, messages } from '@/database/conversations.js';
import { workspaceActionSettings, workspacesIntegrations } from '@/database/integrations.js';
import { agentsKnowledgeSources, knowledgeSources } from '@/database/knowledge.js';
import { setActionCatalog } from '@/modules/actions/action-catalog.js';
import { signAccessToken } from '@/modules/auth/auth.crypto.js';
import { createUser } from '@/modules/auth/auth.repository.js';
import { insertWorkspace } from '@/modules/workspaces/workspaces.repository.js';
import { createTestRuntime } from '../helpers/test-runtime.js';
import type { TestRuntime } from '../helpers/test-runtime.js';

type HttpMethod = 'get' | 'post' | 'patch' | 'put' | 'delete';
type RequestCase = readonly [method: HttpMethod, path: string, body?: Record<string, unknown>];

describe('Agents HTTP integration (/api/v1/workspaces/:workspaceId/agents)', () => {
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

  async function seedOwner(name: string, email: string, workspaceName: string) {
    const user = await createUser({ name, email, passwordHash: 'hash' });
    const token = await signAccessToken({ userId: user.id, sessionId: `sess-${user.id}` });
    const workspace = await insertWorkspace({ ownerId: user.id, name: workspaceName });
    return { user, token, workspace };
  }

  function send(
    app: ReturnType<typeof createApp>,
    [method, path, body]: RequestCase,
    token?: string,
  ) {
    const req = request(app)[method](path);
    if (token) req.set('Authorization', `Bearer ${token}`);
    return body !== undefined ? req.send(body) : req;
  }

  it('enforces auth and owner-only 404 isolation for workspaces and agents', async () => {
    const app = createApp();
    const owner = await seedOwner('Hana', 'hana@acm.com', 'Hana Studio');
    const other = await seedOwner('Omar', 'omar@acm.com', 'Omar Studio');
    const otherOwnedWs = await insertWorkspace({ ownerId: owner.user.id, name: 'Second Studio' });
    const base = `/api/v1/workspaces/${owner.workspace.id}/agents`;

    const created = await send(
      app,
      ['post', base, { name: 'Support Bot', instructions: 'Help.' }],
      owner.token,
    );
    expect(created.status).toBe(201);
    const agentId = created.body.data.id as number;

    const allEndpoints: RequestCase[] = [
      ['get', base],
      ['post', base, { name: 'Bot', instructions: 'Help.' }],
      ['get', `${base}/${agentId}`],
      ['patch', `${base}/${agentId}`, { name: 'New' }],
      ['put', `${base}/${agentId}/actions`, { toolKeys: [] }],
      ['put', `${base}/${agentId}/knowledge`, { sourceIds: [] }],
      ['delete', `${base}/${agentId}`],
    ];

    for (const c of allEndpoints) {
      const unauth = await send(app, c);
      expect(unauth.status).toBe(401);
      expect(unauth.body).toEqual({ error: { code: 'UNAUTHENTICATED' } });

      const nonOwner = await send(app, c, other.token);
      expect(nonOwner.status).toBe(404);
      expect(nonOwner.body).toEqual({
        error: { code: 'NOT_FOUND', details: [{ resource: 'workspace' }] },
      });
    }

    const missingWs = await send(app, ['get', '/api/v1/workspaces/999999/agents'], owner.token);
    expect(missingWs.status).toBe(404);
    expect(missingWs.body).toEqual({
      error: { code: 'NOT_FOUND', details: [{ resource: 'workspace' }] },
    });

    const missingAgentCases: RequestCase[] = [
      ['get', `/api/v1/workspaces/${otherOwnedWs.id}/agents/${agentId}`],
      ['patch', `/api/v1/workspaces/${otherOwnedWs.id}/agents/${agentId}`, { name: 'Cross' }],
      ['put', `/api/v1/workspaces/${otherOwnedWs.id}/agents/${agentId}/actions`, { toolKeys: [] }],
      [
        'put',
        `/api/v1/workspaces/${otherOwnedWs.id}/agents/${agentId}/knowledge`,
        { sourceIds: [] },
      ],
      ['delete', `/api/v1/workspaces/${otherOwnedWs.id}/agents/${agentId}`],
      ['get', `${base}/999999`],
      ['patch', `${base}/999999`, { name: 'Missing' }],
      ['put', `${base}/999999/actions`, { toolKeys: [] }],
      ['put', `${base}/999999/knowledge`, { sourceIds: [] }],
      ['delete', `${base}/999999`],
    ];
    for (const c of missingAgentCases) {
      const res = await send(app, c, owner.token);
      expect(res.status).toBe(404);
      expect(res.body).toEqual({
        error: { code: 'NOT_FOUND', details: [{ resource: 'agent' }] },
      });
    }
  });

  it('rejects invalid params, query bounds, and payloads with 422 VALIDATION_ERROR', async () => {
    const app = createApp();
    const owner = await seedOwner('Hana', 'hana@acm.com', 'Acme Studio');
    const base = `/api/v1/workspaces/${owner.workspace.id}/agents`;

    const created = await send(
      app,
      ['post', base, { name: 'Valid Bot', instructions: 'Initial instructions.' }],
      owner.token,
    );
    const agentId = created.body.data.id as number;

    const invalidCases: RequestCase[] = [
      ['get', '/api/v1/workspaces/not-a-number/agents'],
      ['get', '/api/v1/workspaces/999999999999/agents'],
      ['get', `${base}/0`],
      ['get', `${base}?page=0`],
      ['get', `${base}?limit=101`],
      ['get', `${base}?search=${'a'.repeat(101)}`],
      ['get', `${base}?unexpected=1`],
      ['post', base, { name: '   ', instructions: 'Help.' }],
      ['post', base, { name: 'a'.repeat(51), instructions: 'Help.' }],
      ['post', base, { name: 'Bot', instructions: 'x'.repeat(8001) }],
      ['post', base, { name: 'Bot', instructions: 'Help.', extra: true }],
      ['patch', `${base}/${agentId}`, {}],
      ['patch', `${base}/${agentId}`, { name: '   ' }],
      ['patch', `${base}/${agentId}`, { name: 'Ok', extra: true }],
      ['put', `${base}/${agentId}/actions`, { toolKeys: ['   '] }],
      ['put', `${base}/${agentId}/actions`, { toolKeys: [], extra: true }],
      ['put', `${base}/${agentId}/knowledge`, { sourceIds: ['1'] }],
      ['put', `${base}/${agentId}/knowledge`, { sourceIds: [0] }],
    ];

    for (const c of invalidCases) {
      const res = await send(app, c, owner.token);
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
  });

  it('creates, views, partially edits, and enforces unique names per workspace', async () => {
    const app = createApp();
    const owner = await seedOwner('Hana', 'hana@acm.com', 'Workspace A');
    const wsB = await insertWorkspace({ ownerId: owner.user.id, name: 'Workspace B' });
    const baseA = `/api/v1/workspaces/${owner.workspace.id}/agents`;
    const baseB = `/api/v1/workspaces/${wsB.id}/agents`;

    const createA1 = await send(
      app,
      ['post', baseA, { name: '  Sales Agent  ', instructions: '  Answer sales inquiries.  ' }],
      owner.token,
    );
    expect(createA1.status).toBe(201);
    expect(createA1.body.data).toMatchObject({
      name: 'Sales Agent',
      instructions: 'Answer sales inquiries.',
      assignedActions: [],
      assignedSources: [],
    });
    const agent1Id = createA1.body.data.id as number;

    const dupCreate = await send(
      app,
      ['post', baseA, { name: 'Sales Agent', instructions: 'Duplicate.' }],
      owner.token,
    );
    expect(dupCreate.status).toBe(409);
    expect(dupCreate.body).toEqual({ error: { code: 'DUPLICATE_NAME' } });

    const createB1 = await send(
      app,
      ['post', baseB, { name: 'Sales Agent', instructions: 'Workspace B sales.' }],
      owner.token,
    );
    expect(createB1.status).toBe(201);

    await send(
      app,
      ['post', baseA, { name: 'Billing Agent', instructions: 'Handle invoices.' }],
      owner.token,
    );

    const detail = await send(app, ['get', `${baseA}/${agent1Id}`], owner.token);
    expect(detail.status).toBe(200);
    expect(detail.body.data).toEqual(createA1.body.data);

    expect(
      (
        await send(
          app,
          ['patch', `${baseA}/${agent1Id}`, { name: '  Enterprise Sales  ' }],
          owner.token,
        )
      ).status,
    ).toBe(204);
    expect(
      (
        await send(
          app,
          ['patch', `${baseA}/${agent1Id}`, { instructions: 'Updated enterprise guidance.' }],
          owner.token,
        )
      ).status,
    ).toBe(204);
    expect(
      (
        await send(
          app,
          ['patch', `${baseA}/${agent1Id}`, { name: 'Enterprise Sales' }],
          owner.token,
        )
      ).status,
    ).toBe(204);

    const patchConflict = await send(
      app,
      ['patch', `${baseA}/${agent1Id}`, { name: 'Billing Agent' }],
      owner.token,
    );
    expect(patchConflict.status).toBe(409);
    expect(patchConflict.body).toEqual({ error: { code: 'DUPLICATE_NAME' } });

    const finalDetail = await send(app, ['get', `${baseA}/${agent1Id}`], owner.token);
    expect(finalDetail.body.data).toMatchObject({
      name: 'Enterprise Sales',
      instructions: 'Updated enterprise guidance.',
    });
    expect(Date.parse(finalDetail.body.data.updatedAt)).toBeGreaterThanOrEqual(
      Date.parse(createA1.body.data.updatedAt),
    );
  });

  it('lists agents newest first with pagination, action counts, Unicode summaries, and escaped search', async () => {
    const app = createApp();
    const owner = await seedOwner('Hana', 'hana@acm.com', 'Acme Studio');
    const base = `/api/v1/workspaces/${owner.workspace.id}/agents`;

    const empty = await send(app, ['get', base], owner.token);
    expect(empty.status).toBe(200);
    expect(empty.body).toEqual({ data: [], meta: { page: 1, limit: 20, total: 0, totalPages: 0 } });

    const exact100Emoji = '😀'.repeat(100);
    const over100Emoji = '😀'.repeat(101);
    const db = getDb();

    const [a1, a2, a3, a4, a5] = await db
      .insert(agents)
      .values([
        {
          workspaceId: owner.workspace.id,
          name: '50% Off Bot',
          instructions: exact100Emoji,
          createdAt: new Date('2026-11-29T10:00:00Z'),
          updatedAt: new Date('2026-11-29T10:00:00Z'),
        },
        {
          workspaceId: owner.workspace.id,
          name: '500 Off Bot',
          instructions: over100Emoji,
          createdAt: new Date('2026-11-29T11:00:00Z'),
          updatedAt: new Date('2026-11-29T11:00:00Z'),
        },
        {
          workspaceId: owner.workspace.id,
          name: 'order_helper',
          instructions: 'Short.',
          createdAt: new Date('2026-11-29T12:00:00Z'),
          updatedAt: new Date('2026-11-29T12:00:00Z'),
        },
        {
          workspaceId: owner.workspace.id,
          name: 'orderXhelper',
          instructions: 'Short.',
          createdAt: new Date('2026-11-29T13:00:00Z'),
          updatedAt: new Date('2026-11-29T13:00:00Z'),
        },
        {
          workspaceId: owner.workspace.id,
          name: 'path\\agent',
          instructions: 'Backslash.',
          createdAt: new Date('2026-11-29T14:00:00Z'),
          updatedAt: new Date('2026-11-29T14:00:00Z'),
        },
      ])
      .returning();

    await db.insert(agentsActions).values([
      { agentId: a2.id, toolKey: 'vondera__get_product', requiresApproval: false },
      { agentId: a2.id, toolKey: 'vondera__create_order', requiresApproval: true },
    ]);

    const page1 = await send(app, ['get', `${base}?page=1&limit=2&search=`], owner.token);
    expect(page1.body.meta).toEqual({ page: 1, limit: 2, total: 5, totalPages: 3 });
    expect(page1.body.data.map((i: { id: number }) => i.id)).toEqual([a5.id, a4.id]);

    const page2 = await send(app, ['get', `${base}?page=2&limit=2`], owner.token);
    expect(page2.body.data.map((i: { id: number }) => i.id)).toEqual([a3.id, a2.id]);
    expect(page2.body.data[1]).toMatchObject({
      id: a2.id,
      instructionSummary: `${exact100Emoji}...`,
      assignedActionsCount: 2,
    });

    const page3 = await send(app, ['get', `${base}?page=3&limit=2`], owner.token);
    expect(page3.body.data).toMatchObject([{ id: a1.id, instructionSummary: exact100Emoji }]);

    const outOfRange = await send(app, ['get', `${base}?page=10&limit=2`], owner.token);
    expect(outOfRange.body).toEqual({
      data: [],
      meta: { page: 10, limit: 2, total: 5, totalPages: 3 },
    });

    for (const [term, expectedIds] of [
      ['50%', [a1.id]],
      ['order_', [a3.id]],
      ['path\\', [a5.id]],
      ['OFF', [a2.id, a1.id]],
    ] as const) {
      const res = await send(
        app,
        ['get', `${base}?search=${encodeURIComponent(term)}`],
        owner.token,
      );
      expect(res.body.data.map((i: { id: number }) => i.id)).toEqual(expectedIds);
    }
  });

  it('hard-deletes an agent and cascades owned records while detaching channels and keeping knowledge', async () => {
    const app = createApp();
    const owner = await seedOwner('Hana', 'hana@acm.com', 'Acme Studio');
    const base = `/api/v1/workspaces/${owner.workspace.id}/agents`;

    const created = await send(
      app,
      ['post', base, { name: 'Cascade Agent', instructions: 'Operate channels.' }],
      owner.token,
    );
    const agentId = created.body.data.id as number;
    const db = getDb();

    await db
      .insert(agentsActions)
      .values({ agentId, toolKey: 'vondera__get_product', requiresApproval: false });
    const [source] = await db
      .insert(knowledgeSources)
      .values({
        workspaceId: owner.workspace.id,
        sourceType: 'url',
        contentHash: 'a'.repeat(64),
        name: 'FAQ',
        url: 'https://example.com/faq',
        status: 'ready',
        createdBy: owner.user.id,
      })
      .returning();
    await db.insert(agentsKnowledgeSources).values({ agentId, sourceId: source.id });

    const [channel] = await db
      .insert(workspacesChannels)
      .values({ workspaceId: owner.workspace.id, channelType: 'widget', name: 'Chat', agentId })
      .returning();
    const [conversation] = await db
      .insert(conversations)
      .values({ workspaceId: owner.workspace.id, agentId, channelId: channel.id })
      .returning();

    await db
      .insert(messages)
      .values({ conversationId: conversation.id, senderType: 'user', content: 'Hi' });
    await db.insert(executions).values({
      workspaceId: owner.workspace.id,
      agentId,
      conversationId: conversation.id,
      integrationKey: 'vondera',
      toolKey: 'vondera__get_product',
      idempotencyKey: 'idem-1',
    });
    await db.insert(approvals).values({
      id: '00000000-0000-0000-0000-000000000001',
      workspaceId: owner.workspace.id,
      agentId,
      conversationId: conversation.id,
      jobId: 'job-1',
      toolKey: 'vondera__create_order',
      integrationKey: 'vondera',
      effectSummary: 'Create order #100',
    });

    const deleted = await send(app, ['delete', `${base}/${agentId}`], owner.token);
    expect(deleted.status).toBe(204);
    expect((await send(app, ['get', `${base}/${agentId}`], owner.token)).status).toBe(404);

    expect(await db.select().from(agentsActions).where(eq(agentsActions.agentId, agentId))).toEqual(
      [],
    );
    expect(
      await db
        .select()
        .from(agentsKnowledgeSources)
        .where(eq(agentsKnowledgeSources.agentId, agentId)),
    ).toEqual([]);
    expect(await db.select().from(conversations).where(eq(conversations.agentId, agentId))).toEqual(
      [],
    );
    expect(
      await db.select().from(messages).where(eq(messages.conversationId, conversation.id)),
    ).toEqual([]);
    expect(await db.select().from(executions).where(eq(executions.agentId, agentId))).toEqual([]);
    expect(await db.select().from(approvals).where(eq(approvals.agentId, agentId))).toEqual([]);

    const [remainingChannel] = await db
      .select()
      .from(workspacesChannels)
      .where(eq(workspacesChannels.id, channel.id));
    expect(remainingChannel?.agentId).toBeNull();

    const [remainingSource] = await db
      .select()
      .from(knowledgeSources)
      .where(eq(knowledgeSources.id, source.id));
    expect(remainingSource?.name).toBe('FAQ');
  });

  it('creates with initial assignments atomically and derives live action/source state on view', async () => {
    const app = createApp();
    const owner = await seedOwner('Hana', 'hana@acm.com', 'Acme Studio');
    const otherWs = await insertWorkspace({ ownerId: owner.user.id, name: 'Other Studio' });
    const base = `/api/v1/workspaces/${owner.workspace.id}/agents`;
    const db = getDb();

    setActionCatalog([
      {
        toolKey: 'vondera__get_product',
        integrationKey: 'vondera',
        sideEffect: 'read',
        defaultRequiresApproval: false,
      },
      {
        toolKey: 'vondera__create_order',
        integrationKey: 'vondera',
        sideEffect: 'write',
        defaultRequiresApproval: true,
      },
      {
        toolKey: 'vondera__disabled_op',
        integrationKey: 'vondera',
        sideEffect: 'read',
        defaultRequiresApproval: false,
      },
      {
        toolKey: 'shopify__list_orders',
        integrationKey: 'shopify',
        sideEffect: 'read',
        defaultRequiresApproval: false,
      },
    ]);

    await db.insert(workspacesIntegrations).values([
      {
        workspaceId: owner.workspace.id,
        integrationKey: 'vondera',
        externalAccountId: 'v-1',
        encryptedCredentials: 'enc',
        status: 'connected',
      },
      {
        workspaceId: owner.workspace.id,
        integrationKey: 'shopify',
        externalAccountId: 's-1',
        encryptedCredentials: 'enc',
        status: 'invalid',
      },
    ]);
    await db.insert(workspaceActionSettings).values({
      workspaceId: owner.workspace.id,
      toolKey: 'vondera__disabled_op',
      enabled: false,
    });

    const [srcUrl, srcPdf, srcProc, srcOther] = await db
      .insert(knowledgeSources)
      .values([
        {
          workspaceId: owner.workspace.id,
          sourceType: 'url',
          contentHash: '1'.repeat(64),
          name: 'Docs URL',
          url: 'https://a.test',
          status: 'ready',
          createdAt: new Date('2026-11-29T10:00:00Z'),
        },
        {
          workspaceId: owner.workspace.id,
          sourceType: 'file',
          fileType: 'pdf',
          contentHash: '2'.repeat(64),
          name: 'Policy PDF',
          description: 'Rules',
          status: 'ready',
          createdAt: new Date('2026-11-29T11:00:00Z'),
        },
        {
          workspaceId: owner.workspace.id,
          sourceType: 'file',
          fileType: 'txt',
          contentHash: '3'.repeat(64),
          name: 'Ingesting',
          status: 'processing',
          createdAt: new Date('2026-11-29T12:00:00Z'),
        },
        {
          workspaceId: otherWs.id,
          sourceType: 'url',
          contentHash: '4'.repeat(64),
          name: 'Other WS',
          url: 'https://b.test',
          status: 'ready',
          createdAt: new Date('2026-11-29T13:00:00Z'),
        },
      ])
      .returning();

    // Invalid initial assignments roll back the entire create transaction
    const badCreate = await send(
      app,
      [
        'post',
        base,
        {
          name: 'Rollback Agent',
          instructions: 'Should not persist.',
          toolKeys: ['vondera__disabled_op', 'shopify__list_orders', 'ghost__tool'],
          sourceIds: [srcProc.id, srcOther.id],
        },
      ],
      owner.token,
    );
    expect(badCreate.status).toBe(422);
    expect(badCreate.body.error.code).toBe('VALIDATION_ERROR');
    expect(badCreate.body.error.details).toEqual([
      {
        field: 'toolKeys',
        code: 'invalid_action',
        params: { toolKey: 'vondera__disabled_op', reason: 'disabled' },
      },
      {
        field: 'toolKeys',
        code: 'invalid_action',
        params: { toolKey: 'shopify__list_orders', reason: 'unavailable' },
      },
      {
        field: 'toolKeys',
        code: 'invalid_action',
        params: { toolKey: 'ghost__tool', reason: 'unknown' },
      },
      {
        field: 'sourceIds',
        code: 'invalid_source',
        params: { sourceId: srcProc.id, reason: 'not_ready' },
      },
      {
        field: 'sourceIds',
        code: 'invalid_source',
        params: { sourceId: srcOther.id, reason: 'not_found' },
      },
    ]);
    expect(
      await db.select().from(agents).where(eq(agents.workspaceId, owner.workspace.id)),
    ).toEqual([]);

    // Valid create deduplicates inputs and returns sorted actions & newest-first sources
    const created = await send(
      app,
      [
        'post',
        base,
        {
          name: 'Ops Agent',
          instructions: 'Run operations.',
          toolKeys: ['vondera__get_product', 'vondera__create_order', 'vondera__get_product'],
          sourceIds: [srcUrl.id, srcPdf.id, srcUrl.id],
        },
      ],
      owner.token,
    );
    expect(created.status).toBe(201);
    const agentId = created.body.data.id as number;
    expect(created.body.data.assignedActions).toEqual([
      {
        toolKey: 'vondera__create_order',
        integrationKey: 'vondera',
        availability: 'enabled',
        requiresApproval: true,
      },
      {
        toolKey: 'vondera__get_product',
        integrationKey: 'vondera',
        availability: 'enabled',
        requiresApproval: false,
      },
    ]);
    expect(created.body.data.assignedSources).toMatchObject([
      {
        id: srcPdf.id,
        name: 'Policy PDF',
        description: 'Rules',
        type: 'pdf',
        availability: 'ready',
      },
      { id: srcUrl.id, name: 'Docs URL', description: null, type: 'url', availability: 'ready' },
    ]);

    // Live view reflects disabled override, invalid connection precedence, unknown fallback, and source status
    await db.insert(workspaceActionSettings).values({
      workspaceId: owner.workspace.id,
      toolKey: 'vondera__get_product',
      enabled: false,
    });
    await db.insert(agentsActions).values([
      { agentId, toolKey: 'shopify__list_orders', requiresApproval: false },
      { agentId, toolKey: 'legacy__removed', requiresApproval: true },
    ]);
    await db
      .update(knowledgeSources)
      .set({ status: 'failed' })
      .where(eq(knowledgeSources.id, srcUrl.id));

    const detail = await send(app, ['get', `${base}/${agentId}`], owner.token);
    expect(detail.status).toBe(200);
    expect(detail.body.data.assignedActions).toEqual([
      {
        toolKey: 'legacy__removed',
        integrationKey: null,
        availability: 'unavailable',
        requiresApproval: true,
      },
      {
        toolKey: 'shopify__list_orders',
        integrationKey: 'shopify',
        availability: 'unavailable',
        requiresApproval: false,
      },
      {
        toolKey: 'vondera__create_order',
        integrationKey: 'vondera',
        availability: 'enabled',
        requiresApproval: true,
      },
      {
        toolKey: 'vondera__get_product',
        integrationKey: 'vondera',
        availability: 'disabled',
        requiresApproval: false,
      },
    ]);
    expect(detail.body.data.assignedSources).toMatchObject([
      { id: srcPdf.id, availability: 'ready' },
      { id: srcUrl.id, availability: 'failed' },
    ]);
  });

  it('replaces agent actions and knowledge while preserving locked grants, approval flags, and non-ready sources', async () => {
    const app = createApp();
    const owner = await seedOwner('Hana', 'hana@acm.com', 'Acme Studio');
    const otherWs = await insertWorkspace({ ownerId: owner.user.id, name: 'Other Studio' });
    const base = `/api/v1/workspaces/${owner.workspace.id}/agents`;
    const db = getDb();

    setActionCatalog([
      {
        toolKey: 'vondera__a_keep',
        integrationKey: 'vondera',
        sideEffect: 'read',
        defaultRequiresApproval: false,
      },
      {
        toolKey: 'vondera__b_remove',
        integrationKey: 'vondera',
        sideEffect: 'read',
        defaultRequiresApproval: false,
      },
      {
        toolKey: 'vondera__c_add',
        integrationKey: 'vondera',
        sideEffect: 'write',
        defaultRequiresApproval: true,
      },
      {
        toolKey: 'vondera__d_disabled',
        integrationKey: 'vondera',
        sideEffect: 'read',
        defaultRequiresApproval: false,
      },
      {
        toolKey: 'shopify__e_invalid',
        integrationKey: 'shopify',
        sideEffect: 'read',
        defaultRequiresApproval: false,
      },
      {
        toolKey: 'stripe__f_unconnected',
        integrationKey: 'stripe',
        sideEffect: 'read',
        defaultRequiresApproval: false,
      },
    ]);

    await db.insert(workspacesIntegrations).values([
      {
        workspaceId: owner.workspace.id,
        integrationKey: 'vondera',
        externalAccountId: 'v-1',
        encryptedCredentials: 'enc',
        status: 'connected',
      },
      {
        workspaceId: owner.workspace.id,
        integrationKey: 'shopify',
        externalAccountId: 's-1',
        encryptedCredentials: 'enc',
        status: 'invalid',
      },
    ]);
    await db.insert(workspaceActionSettings).values({
      workspaceId: owner.workspace.id,
      toolKey: 'vondera__d_disabled',
      enabled: false,
    });

    const created = await send(
      app,
      ['post', base, { name: 'Locked Agent', instructions: 'Test locks.' }],
      owner.token,
    );
    const agentId = created.body.data.id as number;

    await db.insert(agentsActions).values([
      // Customized requiresApproval: true (catalog default is false) must survive PUT untouched
      { agentId, toolKey: 'vondera__a_keep', requiresApproval: true },
      { agentId, toolKey: 'vondera__b_remove', requiresApproval: false },
      { agentId, toolKey: 'vondera__d_disabled', requiresApproval: false },
      { agentId, toolKey: 'shopify__e_invalid', requiresApproval: false },
      { agentId, toolKey: 'legacy__unknown', requiresApproval: true },
    ]);

    // Adding an unknown or unconnected-integration tool fails 422 with per-item params
    const badActions = await send(
      app,
      [
        'put',
        `${base}/${agentId}/actions`,
        { toolKeys: ['vondera__a_keep', 'unlisted__tool', 'stripe__f_unconnected'] },
      ],
      owner.token,
    );
    expect(badActions.status).toBe(422);
    expect(badActions.body.error.details).toEqual([
      {
        field: 'toolKeys',
        code: 'invalid_action',
        params: { toolKey: 'unlisted__tool', reason: 'unknown' },
      },
      {
        field: 'toolKeys',
        code: 'invalid_action',
        params: { toolKey: 'stripe__f_unconnected', reason: 'unavailable' },
      },
    ]);

    // Re-submitting already-assigned locked grants succeeds (200) without triggering 422
    const keepLockedActions = await send(
      app,
      [
        'put',
        `${base}/${agentId}/actions`,
        {
          toolKeys: [
            'vondera__a_keep',
            'vondera__b_remove',
            'vondera__d_disabled',
            'shopify__e_invalid',
            'legacy__unknown',
          ],
        },
      ],
      owner.token,
    );
    expect(keepLockedActions.status).toBe(200);
    expect(keepLockedActions.body.data).toHaveLength(5);

    // Omitting locked grants preserves them; omitting enabled b_remove deletes it; a_keep keeps requiresApproval: true
    const putActions = await send(
      app,
      [
        'put',
        `${base}/${agentId}/actions`,
        { toolKeys: ['vondera__a_keep', 'vondera__c_add', 'vondera__c_add'] },
      ],
      owner.token,
    );
    expect(putActions.status).toBe(200);
    expect(putActions.body.data).toEqual([
      {
        toolKey: 'legacy__unknown',
        integrationKey: null,
        availability: 'unavailable',
        requiresApproval: true,
      },
      {
        toolKey: 'shopify__e_invalid',
        integrationKey: 'shopify',
        availability: 'unavailable',
        requiresApproval: false,
      },
      {
        toolKey: 'vondera__a_keep',
        integrationKey: 'vondera',
        availability: 'enabled',
        requiresApproval: true,
      },
      {
        toolKey: 'vondera__c_add',
        integrationKey: 'vondera',
        availability: 'enabled',
        requiresApproval: true,
      },
      {
        toolKey: 'vondera__d_disabled',
        integrationKey: 'vondera',
        availability: 'disabled',
        requiresApproval: false,
      },
    ]);

    // Knowledge sources: ready kept/removed/added + locked processing/failed + invalid additions
    const [sKeep, sRemove, sAdd, sProc, sFail, sNewProc, sOther] = await db
      .insert(knowledgeSources)
      .values([
        {
          workspaceId: owner.workspace.id,
          sourceType: 'file',
          fileType: 'docx',
          contentHash: 'a1'.repeat(32),
          name: 'Keep',
          status: 'ready',
          createdAt: new Date('2026-11-29T10:00:00Z'),
        },
        {
          workspaceId: owner.workspace.id,
          sourceType: 'url',
          contentHash: 'b2'.repeat(32),
          name: 'Remove',
          url: 'https://r.test',
          status: 'ready',
          createdAt: new Date('2026-11-29T11:00:00Z'),
        },
        {
          workspaceId: owner.workspace.id,
          sourceType: 'file',
          fileType: 'txt',
          contentHash: 'c3'.repeat(32),
          name: 'Add',
          status: 'ready',
          createdAt: new Date('2026-11-29T12:00:00Z'),
        },
        {
          workspaceId: owner.workspace.id,
          sourceType: 'url',
          contentHash: 'd4'.repeat(32),
          name: 'Proc',
          url: 'https://p.test',
          status: 'processing',
          createdAt: new Date('2026-11-29T13:00:00Z'),
        },
        {
          workspaceId: owner.workspace.id,
          sourceType: 'file',
          fileType: 'pdf',
          contentHash: 'e5'.repeat(32),
          name: 'Fail',
          status: 'failed',
          createdAt: new Date('2026-11-29T14:00:00Z'),
        },
        {
          workspaceId: owner.workspace.id,
          sourceType: 'url',
          contentHash: 'f6'.repeat(32),
          name: 'Unassigned Proc',
          url: 'https://u.test',
          status: 'processing',
          createdAt: new Date('2026-11-29T15:00:00Z'),
        },
        {
          workspaceId: otherWs.id,
          sourceType: 'url',
          contentHash: '07'.repeat(32),
          name: 'Foreign',
          url: 'https://o.test',
          status: 'ready',
          createdAt: new Date('2026-11-29T16:00:00Z'),
        },
      ])
      .returning();

    await db.insert(agentsKnowledgeSources).values([
      { agentId, sourceId: sKeep.id },
      { agentId, sourceId: sRemove.id },
      { agentId, sourceId: sProc.id },
      { agentId, sourceId: sFail.id },
    ]);

    const badKnowledge = await send(
      app,
      ['put', `${base}/${agentId}/knowledge`, { sourceIds: [sKeep.id, sNewProc.id, sOther.id] }],
      owner.token,
    );
    expect(badKnowledge.status).toBe(422);
    expect(badKnowledge.body.error.details).toEqual([
      {
        field: 'sourceIds',
        code: 'invalid_source',
        params: { sourceId: sNewProc.id, reason: 'not_ready' },
      },
      {
        field: 'sourceIds',
        code: 'invalid_source',
        params: { sourceId: sOther.id, reason: 'not_found' },
      },
    ]);

    // Re-submitting already-assigned non-ready sources succeeds (200) without triggering 422
    const keepLockedKnowledge = await send(
      app,
      [
        'put',
        `${base}/${agentId}/knowledge`,
        { sourceIds: [sKeep.id, sRemove.id, sProc.id, sFail.id] },
      ],
      owner.token,
    );
    expect(keepLockedKnowledge.status).toBe(200);
    expect(keepLockedKnowledge.body.data).toHaveLength(4);

    // Omitting sRemove deletes it; omitting sProc & sFail preserves them; newest-first ordering
    const putKnowledge = await send(
      app,
      ['put', `${base}/${agentId}/knowledge`, { sourceIds: [sKeep.id, sAdd.id, sAdd.id] }],
      owner.token,
    );
    expect(putKnowledge.status).toBe(200);
    expect(putKnowledge.body.data).toMatchObject([
      { id: sFail.id, type: 'pdf', availability: 'failed' },
      { id: sProc.id, type: 'url', availability: 'processing' },
      { id: sAdd.id, type: 'txt', availability: 'ready' },
      { id: sKeep.id, type: 'docx', availability: 'ready' },
    ]);

    // Verify invalid connection takes precedence over disabled workspace setting
    await db
      .update(workspacesIntegrations)
      .set({ status: 'invalid' })
      .where(
        and(
          eq(workspacesIntegrations.workspaceId, owner.workspace.id),
          eq(workspacesIntegrations.integrationKey, 'vondera'),
        ),
      );
    const afterInvalid = await send(app, ['get', `${base}/${agentId}`], owner.token);
    expect(
      afterInvalid.body.data.assignedActions.find(
        (a: { toolKey: string }) => a.toolKey === 'vondera__d_disabled',
      ),
    ).toMatchObject({ availability: 'unavailable' });
  });
});
