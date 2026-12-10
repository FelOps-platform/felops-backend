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
import type { ActionCatalogEntry } from '@/modules/actions/action-catalog.js';
import { insertWorkspace } from '@/modules/workspaces/workspaces.repository.js';
import { makeTestActionEntry } from '../helpers/test-action-catalog.js';
import type { TestActionEntryOverrides } from '../helpers/test-action-catalog.js';
import { createTestRuntime, seedOwner } from '../helpers/test-runtime.js';
import type { TestRuntime } from '../helpers/test-runtime.js';

type HttpMethod = 'get' | 'post' | 'patch' | 'put' | 'delete';
type RequestCase = readonly [method: HttpMethod, path: string, body?: Record<string, unknown>];

interface SeedKnowledgeSourceInput {
  workspaceId: number;
  name: string;
  sourceType?: 'url' | 'file';
  fileType?: 'pdf' | 'docx' | 'txt';
  status?: 'ready' | 'processing' | 'failed';
  description?: string | null;
  createdBy?: number;
  createdAt?: Date;
}

describe('Agents HTTP integration (/api/v1/workspaces/:workspaceId/agents)', () => {
  let runtime: TestRuntime;
  let hashCounter = 0;

  beforeAll(async () => {
    runtime = await createTestRuntime();
  });

  afterAll(async () => {
    await runtime.close();
  });

  beforeEach(async () => {
    hashCounter = 0;
    await runtime.reset();
  });

  function send(
    app: ReturnType<typeof createApp>,
    [method, path, body]: RequestCase,
    token?: string,
  ) {
    const req = request(app)[method](path);
    if (token) req.set('Authorization', `Bearer ${token}`);
    return body !== undefined ? req.send(body) : req;
  }

  async function createAgentViaApi(
    app: ReturnType<typeof createApp>,
    input: {
      workspaceId: number;
      token: string;
      name?: string;
      instructions?: string;
      actions?: Array<{ toolKey: string; requiresApproval: boolean }>;
      sourceIds?: number[];
    },
  ) {
    const res = await send(
      app,
      [
        'post',
        `/api/v1/workspaces/${input.workspaceId}/agents`,
        {
          name: input.name ?? 'Support Bot',
          instructions: input.instructions ?? 'Help customers.',
          ...(input.actions ? { actions: input.actions } : {}),
          ...(input.sourceIds ? { sourceIds: input.sourceIds } : {}),
        },
      ],
      input.token,
    );
    expect(res.status).toBe(201);
    return res.body.data as {
      id: number;
      name: string;
      instructions: string;
      assignedActions: unknown[];
      assignedSources: unknown[];
      createdAt: string;
      updatedAt: string;
    };
  }

  function makeCatalogEntry(
    toolKey: string,
    overrides?: Partial<Omit<TestActionEntryOverrides, 'toolKey'>>,
  ): ActionCatalogEntry {
    return makeTestActionEntry({
      toolKey,
      ...overrides,
    });
  }

  async function seedIntegration(input: {
    workspaceId: number;
    integrationKey: string;
    status?: 'connected' | 'invalid';
  }) {
    await getDb()
      .insert(workspacesIntegrations)
      .values({
        workspaceId: input.workspaceId,
        integrationKey: input.integrationKey,
        externalAccountId: `ext-${input.integrationKey}`,
        encryptedCredentials: 'enc',
        status: input.status ?? 'connected',
      });
  }

  async function seedKnowledgeSource(input: SeedKnowledgeSourceInput) {
    hashCounter += 1;
    const sourceType = input.sourceType ?? (input.fileType ? 'file' : 'url');
    const [row] = await getDb()
      .insert(knowledgeSources)
      .values({
        workspaceId: input.workspaceId,
        sourceType,
        fileType: sourceType === 'file' ? (input.fileType ?? 'pdf') : null,
        url: sourceType === 'url' ? `https://example.test/source-${hashCounter}` : null,
        contentHash: String(hashCounter).padStart(64, '0'),
        name: input.name,
        description: input.description ?? null,
        status: input.status ?? 'ready',
        createdBy: input.createdBy ?? null,
        createdAt: input.createdAt ?? new Date(Date.UTC(2026, 10, 29, 10, hashCounter, 0)),
      })
      .returning();
    return row;
  }

  describe('auth and owner isolation', () => {
    it('rejects unauthenticated (401) and non-owner (404 workspace) requests across all agent routes', async () => {
      const app = createApp();
      const owner = await seedOwner({
        name: 'Hana',
        email: 'hana@acm.com',
        workspaceName: 'Hana Studio',
      });
      const other = await seedOwner({
        name: 'Omar',
        email: 'omar@acm.com',
        workspaceName: 'Omar Studio',
      });
      const agent = await createAgentViaApi(app, {
        workspaceId: owner.workspace.id,
        token: owner.token,
      });
      const base = `/api/v1/workspaces/${owner.workspace.id}/agents`;

      const endpoints: Array<{ label: string; req: RequestCase }> = [
        { label: 'GET /agents', req: ['get', base] },
        { label: 'POST /agents', req: ['post', base, { name: 'Bot', instructions: 'Help.' }] },
        {
          label: 'GET /agents/name-availability',
          req: ['get', `${base}/name-availability?name=Bot`],
        },
        { label: 'GET /agents/:agentId', req: ['get', `${base}/${agent.id}`] },
        { label: 'PATCH /agents/:agentId', req: ['patch', `${base}/${agent.id}`, { name: 'New' }] },
        {
          label: 'PUT /agents/:agentId/actions',
          req: ['put', `${base}/${agent.id}/actions`, { actions: [] }],
        },
        {
          label: 'PUT /agents/:agentId/knowledge',
          req: ['put', `${base}/${agent.id}/knowledge`, { sourceIds: [] }],
        },
        { label: 'DELETE /agents/:agentId', req: ['delete', `${base}/${agent.id}`] },
      ];

      for (const { label, req } of endpoints) {
        const unauth = await send(app, req);
        expect(unauth.status, `unauth ${label}`).toBe(401);
        expect(unauth.body, `unauth ${label}`).toEqual({ error: { code: 'UNAUTHENTICATED' } });

        const nonOwner = await send(app, req, other.token);
        expect(nonOwner.status, `non-owner ${label}`).toBe(404);
        expect(nonOwner.body, `non-owner ${label}`).toEqual({
          error: { code: 'NOT_FOUND', details: [{ resource: 'workspace' }] },
        });
      }

      const missingWs = await send(app, ['get', '/api/v1/workspaces/999999/agents'], owner.token);
      expect(missingWs.status).toBe(404);
      expect(missingWs.body).toEqual({
        error: { code: 'NOT_FOUND', details: [{ resource: 'workspace' }] },
      });
    });

    it('returns 404 agent for cross-workspace and missing agentId across agent-scoped routes', async () => {
      const app = createApp();
      const owner = await seedOwner({ email: 'hana@acm.com', workspaceName: 'First Studio' });
      const secondWs = await insertWorkspace({ ownerId: owner.user.id, name: 'Second Studio' });
      const agent = await createAgentViaApi(app, {
        workspaceId: owner.workspace.id,
        token: owner.token,
      });

      const scopedEndpoints: Array<{
        label: string;
        method: HttpMethod;
        suffix: string;
        body?: Record<string, unknown>;
      }> = [
        { label: 'GET /agents/:agentId', method: 'get', suffix: '' },
        { label: 'PATCH /agents/:agentId', method: 'patch', suffix: '', body: { name: 'X' } },
        {
          label: 'PUT /agents/:agentId/actions',
          method: 'put',
          suffix: '/actions',
          body: { actions: [] },
        },
        {
          label: 'PUT /agents/:agentId/knowledge',
          method: 'put',
          suffix: '/knowledge',
          body: { sourceIds: [] },
        },
        { label: 'DELETE /agents/:agentId', method: 'delete', suffix: '' },
      ];

      for (const { label, method, suffix, body } of scopedEndpoints) {
        const crossWorkspace = await send(
          app,
          [method, `/api/v1/workspaces/${secondWs.id}/agents/${agent.id}${suffix}`, body],
          owner.token,
        );
        expect(crossWorkspace.status, `cross-workspace ${label}`).toBe(404);
        expect(crossWorkspace.body, `cross-workspace ${label}`).toEqual({
          error: { code: 'NOT_FOUND', details: [{ resource: 'agent' }] },
        });

        const missingAgent = await send(
          app,
          [method, `/api/v1/workspaces/${owner.workspace.id}/agents/999999${suffix}`, body],
          owner.token,
        );
        expect(missingAgent.status, `missing agent ${label}`).toBe(404);
        expect(missingAgent.body, `missing agent ${label}`).toEqual({
          error: { code: 'NOT_FOUND', details: [{ resource: 'agent' }] },
        });
      }
    });
  });

  describe('request validation', () => {
    it.each<{
      label: string;
      method: HttpMethod;
      buildPath: (workspaceId: number, agentId: number) => string;
      body?: Record<string, unknown>;
    }>([
      {
        label: 'int4 overflow workspaceId param',
        method: 'get',
        buildPath: () => '/api/v1/workspaces/999999999999/agents',
      },
      {
        label: 'unknown query parameter',
        method: 'get',
        buildPath: (ws) => `/api/v1/workspaces/${ws}/agents?unexpected=1`,
      },
      {
        label: 'blank trimmed name on create',
        method: 'post',
        buildPath: (ws) => `/api/v1/workspaces/${ws}/agents`,
        body: { name: '   ', instructions: 'Help.' },
      },
      {
        label: 'empty patch payload (custom refine)',
        method: 'patch',
        buildPath: (ws, id) => `/api/v1/workspaces/${ws}/agents/${id}`,
        body: {},
      },
      {
        label: 'duplicate toolKey entries (custom refine)',
        method: 'put',
        buildPath: (ws, id) => `/api/v1/workspaces/${ws}/agents/${id}/actions`,
        body: {
          actions: [
            { toolKey: 'vondera__get_product', requiresApproval: true },
            { toolKey: 'vondera__get_product', requiresApproval: false },
          ],
        },
      },
    ])('rejects $label with 422 VALIDATION_ERROR', async ({ method, buildPath, body }) => {
      const app = createApp();
      const owner = await seedOwner({ email: 'hana@acm.com' });
      const agent = await createAgentViaApi(app, {
        workspaceId: owner.workspace.id,
        token: owner.token,
        name: 'Valid Bot',
      });

      const res = await send(
        app,
        [method, buildPath(owner.workspace.id, agent.id), body],
        owner.token,
      );
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expect(res.body.error.details.length).toBeGreaterThan(0);
    });
  });

  describe('CRUD and unique workspace names', () => {
    it('creates, trims, views, and scopes unique agent names per workspace', async () => {
      const app = createApp();
      const owner = await seedOwner({ email: 'hana@acm.com', workspaceName: 'Workspace A' });
      const wsB = await insertWorkspace({ ownerId: owner.user.id, name: 'Workspace B' });
      const baseA = `/api/v1/workspaces/${owner.workspace.id}/agents`;
      const baseB = `/api/v1/workspaces/${wsB.id}/agents`;

      const created = await createAgentViaApi(app, {
        workspaceId: owner.workspace.id,
        token: owner.token,
        name: '  Sales Agent  ',
        instructions: '  Answer sales inquiries.  ',
      });
      expect(created).toMatchObject({
        name: 'Sales Agent',
        instructions: 'Answer sales inquiries.',
        assignedActions: [],
        assignedSources: [],
      });

      const detail = await send(app, ['get', `${baseA}/${created.id}`], owner.token);
      expect(detail.status).toBe(200);
      expect(detail.body.data).toEqual(created);

      const dupSameWorkspace = await send(
        app,
        ['post', baseA, { name: 'Sales Agent', instructions: 'Duplicate.' }],
        owner.token,
      );
      expect(dupSameWorkspace.status).toBe(409);
      expect(dupSameWorkspace.body).toEqual({ error: { code: 'DUPLICATE_NAME' } });

      const sameNameOtherWorkspace = await send(
        app,
        ['post', baseB, { name: 'Sales Agent', instructions: 'Workspace B sales.' }],
        owner.token,
      );
      expect(sameNameOtherWorkspace.status).toBe(201);
    });

    it('partially updates name and instructions, advances updatedAt, and rejects duplicate names', async () => {
      const app = createApp();
      const owner = await seedOwner({ email: 'hana@acm.com' });
      const base = `/api/v1/workspaces/${owner.workspace.id}/agents`;
      const initialTimestamp = new Date('2026-01-01T00:00:00.000Z');

      const [agent] = await getDb()
        .insert(agents)
        .values({
          workspaceId: owner.workspace.id,
          name: 'Sales Agent',
          instructions: 'Initial guidance.',
          createdAt: initialTimestamp,
          updatedAt: initialTimestamp,
        })
        .returning();
      await createAgentViaApi(app, {
        workspaceId: owner.workspace.id,
        token: owner.token,
        name: 'Billing Agent',
      });

      const renameRes = await send(
        app,
        ['patch', `${base}/${agent.id}`, { name: '  Enterprise Sales  ' }],
        owner.token,
      );
      expect(renameRes.status).toBe(204);

      const editInstructionsRes = await send(
        app,
        ['patch', `${base}/${agent.id}`, { instructions: 'Updated enterprise guidance.' }],
        owner.token,
      );
      expect(editInstructionsRes.status).toBe(204);

      // Re-saving the agent's own name succeeds without triggering a self-conflict.
      const sameNameRes = await send(
        app,
        ['patch', `${base}/${agent.id}`, { name: 'Enterprise Sales' }],
        owner.token,
      );
      expect(sameNameRes.status).toBe(204);

      const conflictRes = await send(
        app,
        ['patch', `${base}/${agent.id}`, { name: 'Billing Agent' }],
        owner.token,
      );
      expect(conflictRes.status).toBe(409);
      expect(conflictRes.body).toEqual({ error: { code: 'DUPLICATE_NAME' } });

      const finalDetail = await send(app, ['get', `${base}/${agent.id}`], owner.token);
      expect(finalDetail.status).toBe(200);
      expect(finalDetail.body.data).toMatchObject({
        name: 'Enterprise Sales',
        instructions: 'Updated enterprise guidance.',
      });
      expect(Date.parse(finalDetail.body.data.updatedAt)).toBeGreaterThan(
        initialTimestamp.getTime(),
      );
    });

    it('checks workspace-scoped agent name availability with trimming and exclude_agent_id', async () => {
      const app = createApp();
      const owner = await seedOwner({ email: 'hana@acm.com', workspaceName: 'Workspace A' });
      const wsB = await insertWorkspace({ ownerId: owner.user.id, name: 'Workspace B' });
      const baseA = `/api/v1/workspaces/${owner.workspace.id}/agents`;
      const baseB = `/api/v1/workspaces/${wsB.id}/agents`;

      const sales = await createAgentViaApi(app, {
        workspaceId: owner.workspace.id,
        token: owner.token,
        name: 'Sales Agent',
      });
      const billing = await createAgentViaApi(app, {
        workspaceId: owner.workspace.id,
        token: owner.token,
        name: 'Billing Agent',
      });

      const cases: Array<[label: string, url: string, expected: boolean]> = [
        ['unused', `${baseA}/name-availability?name=Support%20Agent`, true],
        ['taken trimmed', `${baseA}/name-availability?name=%20Sales%20Agent%20`, false],
        ['other workspace', `${baseB}/name-availability?name=Sales%20Agent`, true],
        [
          'exclude self',
          `${baseA}/name-availability?name=Sales%20Agent&exclude_agent_id=${sales.id}`,
          true,
        ],
        [
          'exclude other',
          `${baseA}/name-availability?name=Sales%20Agent&exclude_agent_id=${billing.id}`,
          false,
        ],
      ];

      for (const [label, url, expected] of cases) {
        const res = await send(app, ['get', url], owner.token);
        expect(res.status, label).toBe(200);
        expect(res.body, label).toEqual({ data: { available: expected } });
      }
    });
  });

  describe('listing, pagination, and search', () => {
    it('returns an empty list with zeroed pagination metadata when workspace has no agents', async () => {
      const app = createApp();
      const owner = await seedOwner({ email: 'hana@acm.com' });

      const res = await send(
        app,
        ['get', `/api/v1/workspaces/${owner.workspace.id}/agents`],
        owner.token,
      );
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ data: [], meta: { page: 1, limit: 20, total: 0, totalPages: 0 } });
    });

    it('lists agents newest first with pagination, action counts, and Unicode-safe instruction summaries', async () => {
      const app = createApp();
      const owner = await seedOwner({ email: 'hana@acm.com' });
      const base = `/api/v1/workspaces/${owner.workspace.id}/agents`;
      const exact100Emoji = '😀'.repeat(100);
      const over100Emoji = '😀'.repeat(101);
      const db = getDb();

      const [a1, a2, a3] = await db
        .insert(agents)
        .values([
          {
            workspaceId: owner.workspace.id,
            name: 'Oldest Agent',
            instructions: exact100Emoji,
            createdAt: new Date('2026-11-29T10:00:00Z'),
            updatedAt: new Date('2026-11-29T10:00:00Z'),
          },
          {
            workspaceId: owner.workspace.id,
            name: 'Middle Agent',
            instructions: over100Emoji,
            createdAt: new Date('2026-11-29T11:00:00Z'),
            updatedAt: new Date('2026-11-29T11:00:00Z'),
          },
          {
            workspaceId: owner.workspace.id,
            name: 'Newest Agent',
            instructions: 'Short.',
            createdAt: new Date('2026-11-29T12:00:00Z'),
            updatedAt: new Date('2026-11-29T12:00:00Z'),
          },
        ])
        .returning();

      await db.insert(agentsActions).values([
        { agentId: a2.id, toolKey: 'vondera__get_product', requiresApproval: false },
        { agentId: a2.id, toolKey: 'vondera__create_order', requiresApproval: true },
      ]);

      const page1 = await send(app, ['get', `${base}?page=1&limit=2&search=`], owner.token);
      expect(page1.status).toBe(200);
      expect(page1.body.meta).toEqual({ page: 1, limit: 2, total: 3, totalPages: 2 });
      expect(page1.body.data.map((i: { id: number }) => i.id)).toEqual([a3.id, a2.id]);
      expect(page1.body.data[1]).toMatchObject({
        id: a2.id,
        instructionSummary: `${exact100Emoji}...`,
        assignedActionsCount: 2,
      });

      const page2 = await send(app, ['get', `${base}?page=2&limit=2`], owner.token);
      expect(page2.body.data).toMatchObject([{ id: a1.id, instructionSummary: exact100Emoji }]);

      const outOfRange = await send(app, ['get', `${base}?page=10&limit=2`], owner.token);
      expect(outOfRange.body).toEqual({
        data: [],
        meta: { page: 10, limit: 2, total: 3, totalPages: 2 },
      });
    });

    it('escapes ILIKE wildcards (%, _, backslash) and matches agent names case-insensitively', async () => {
      const app = createApp();
      const owner = await seedOwner({ email: 'hana@acm.com' });
      const base = `/api/v1/workspaces/${owner.workspace.id}/agents`;

      await getDb()
        .insert(agents)
        .values([
          {
            workspaceId: owner.workspace.id,
            name: '50% Off Bot',
            instructions: 'A',
            createdAt: new Date('2026-11-29T10:00:00Z'),
            updatedAt: new Date('2026-11-29T10:00:00Z'),
          },
          {
            workspaceId: owner.workspace.id,
            name: '500 Off Bot',
            instructions: 'B',
            createdAt: new Date('2026-11-29T11:00:00Z'),
            updatedAt: new Date('2026-11-29T11:00:00Z'),
          },
          {
            workspaceId: owner.workspace.id,
            name: 'order_helper',
            instructions: 'C',
            createdAt: new Date('2026-11-29T12:00:00Z'),
            updatedAt: new Date('2026-11-29T12:00:00Z'),
          },
          {
            workspaceId: owner.workspace.id,
            name: 'orderXhelper',
            instructions: 'D',
            createdAt: new Date('2026-11-29T13:00:00Z'),
            updatedAt: new Date('2026-11-29T13:00:00Z'),
          },
          {
            workspaceId: owner.workspace.id,
            name: 'path\\agent',
            instructions: 'E',
            createdAt: new Date('2026-11-29T14:00:00Z'),
            updatedAt: new Date('2026-11-29T14:00:00Z'),
          },
        ]);

      const cases: Array<{ term: string; expectedNames: string[] }> = [
        { term: '50%', expectedNames: ['50% Off Bot'] },
        { term: 'order_', expectedNames: ['order_helper'] },
        { term: 'path\\', expectedNames: ['path\\agent'] },
        { term: 'OFF', expectedNames: ['500 Off Bot', '50% Off Bot'] },
      ];

      for (const { term, expectedNames } of cases) {
        const res = await send(
          app,
          ['get', `${base}?search=${encodeURIComponent(term)}`],
          owner.token,
        );
        expect(res.status, `search=${term}`).toBe(200);
        expect(
          res.body.data.map((i: { name: string }) => i.name),
          `search=${term}`,
        ).toEqual(expectedNames);
      }
    });
  });

  describe('hard delete', () => {
    it('cascades owned records while detaching channels and keeping workspace knowledge sources', async () => {
      const app = createApp();
      const owner = await seedOwner({ email: 'hana@acm.com' });
      const base = `/api/v1/workspaces/${owner.workspace.id}/agents`;
      const agent = await createAgentViaApi(app, {
        workspaceId: owner.workspace.id,
        token: owner.token,
        name: 'Cascade Agent',
      });
      const db = getDb();

      await db
        .insert(agentsActions)
        .values({ agentId: agent.id, toolKey: 'vondera__get_product', requiresApproval: false });
      const source = await seedKnowledgeSource({
        workspaceId: owner.workspace.id,
        name: 'FAQ',
        createdBy: owner.user.id,
      });
      await db.insert(agentsKnowledgeSources).values({ agentId: agent.id, sourceId: source.id });

      const [channel] = await db
        .insert(workspacesChannels)
        .values({
          workspaceId: owner.workspace.id,
          channelType: 'widget',
          name: 'Chat',
          agentId: agent.id,
        })
        .returning();
      const [conversation] = await db
        .insert(conversations)
        .values({ workspaceId: owner.workspace.id, agentId: agent.id, channelId: channel.id })
        .returning();

      await db
        .insert(messages)
        .values({ conversationId: conversation.id, senderType: 'user', content: 'Hi' });
      await db.insert(executions).values({
        workspaceId: owner.workspace.id,
        agentId: agent.id,
        conversationId: conversation.id,
        integrationKey: 'vondera',
        toolKey: 'vondera__get_product',
        idempotencyKey: 'idem-1',
      });
      await db.insert(approvals).values({
        id: '00000000-0000-0000-0000-000000000001',
        workspaceId: owner.workspace.id,
        agentId: agent.id,
        conversationId: conversation.id,
        jobId: 'job-1',
        toolKey: 'vondera__create_order',
        integrationKey: 'vondera',
        effectSummary: { en: 'Create order #100', ar: 'إنشاء الطلب #100' },
      });

      const deleted = await send(app, ['delete', `${base}/${agent.id}`], owner.token);
      expect(deleted.status).toBe(204);
      expect((await send(app, ['get', `${base}/${agent.id}`], owner.token)).status).toBe(404);

      expect(
        await db.select().from(agentsActions).where(eq(agentsActions.agentId, agent.id)),
      ).toEqual([]);
      expect(
        await db
          .select()
          .from(agentsKnowledgeSources)
          .where(eq(agentsKnowledgeSources.agentId, agent.id)),
      ).toEqual([]);
      expect(
        await db.select().from(conversations).where(eq(conversations.agentId, agent.id)),
      ).toEqual([]);
      expect(
        await db.select().from(messages).where(eq(messages.conversationId, conversation.id)),
      ).toEqual([]);
      expect(await db.select().from(executions).where(eq(executions.agentId, agent.id))).toEqual(
        [],
      );
      expect(await db.select().from(approvals).where(eq(approvals.agentId, agent.id))).toEqual([]);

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
  });

  describe('initial assignments on create and live view derivation', () => {
    function setupActionFixture() {
      setActionCatalog([
        makeCatalogEntry('vondera__get_product'),
        makeCatalogEntry('vondera__create_order', {
          sideEffect: 'write',
        }),
        makeCatalogEntry('vondera__disabled_op'),
        makeCatalogEntry('shopify__list_orders'),
      ]);
    }

    it('rolls back agent creation when initial actions or knowledge sources are invalid', async () => {
      const app = createApp();
      const owner = await seedOwner({ email: 'hana@acm.com' });
      const otherWs = await insertWorkspace({ ownerId: owner.user.id, name: 'Other Studio' });
      const base = `/api/v1/workspaces/${owner.workspace.id}/agents`;

      setupActionFixture();
      await seedIntegration({
        workspaceId: owner.workspace.id,
        integrationKey: 'vondera',
        status: 'connected',
      });
      await seedIntegration({
        workspaceId: owner.workspace.id,
        integrationKey: 'shopify',
        status: 'invalid',
      });
      await getDb().insert(workspaceActionSettings).values({
        workspaceId: owner.workspace.id,
        toolKey: 'vondera__disabled_op',
        enabled: false,
      });

      const processingSource = await seedKnowledgeSource({
        workspaceId: owner.workspace.id,
        name: 'Ingesting',
        fileType: 'txt',
        status: 'processing',
      });
      const foreignSource = await seedKnowledgeSource({
        workspaceId: otherWs.id,
        name: 'Other WS',
      });

      const res = await send(
        app,
        [
          'post',
          base,
          {
            name: 'Rollback Agent',
            instructions: 'Should not persist.',
            actions: [
              { toolKey: 'vondera__disabled_op', requiresApproval: false },
              { toolKey: 'shopify__list_orders', requiresApproval: true },
              { toolKey: 'ghost__tool', requiresApproval: false },
            ],
            sourceIds: [processingSource.id, foreignSource.id],
          },
        ],
        owner.token,
      );

      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expect(res.body.error.details).toEqual([
        {
          field: 'actions',
          code: 'invalid_action',
          params: { toolKey: 'vondera__disabled_op', reason: 'disabled' },
        },
        {
          field: 'actions',
          code: 'invalid_action',
          params: { toolKey: 'shopify__list_orders', reason: 'unavailable' },
        },
        {
          field: 'actions',
          code: 'invalid_action',
          params: { toolKey: 'ghost__tool', reason: 'unknown' },
        },
        {
          field: 'sourceIds',
          code: 'invalid_source',
          params: { sourceId: processingSource.id, reason: 'not_ready' },
        },
        {
          field: 'sourceIds',
          code: 'invalid_source',
          params: { sourceId: foreignSource.id, reason: 'not_found' },
        },
      ]);
      expect(
        await getDb().select().from(agents).where(eq(agents.workspaceId, owner.workspace.id)),
      ).toEqual([]);
    });

    it('stores per-action requiresApproval flags and returns sorted actions and newest-first sources', async () => {
      const app = createApp();
      const owner = await seedOwner({ email: 'hana@acm.com' });

      setupActionFixture();
      await seedIntegration({
        workspaceId: owner.workspace.id,
        integrationKey: 'vondera',
        status: 'connected',
      });
      const srcUrl = await seedKnowledgeSource({
        workspaceId: owner.workspace.id,
        name: 'Docs URL',
        createdAt: new Date('2026-11-29T10:00:00Z'),
      });
      const srcPdf = await seedKnowledgeSource({
        workspaceId: owner.workspace.id,
        name: 'Policy PDF',
        fileType: 'pdf',
        description: 'Rules',
        createdAt: new Date('2026-11-29T11:00:00Z'),
      });

      const created = await createAgentViaApi(app, {
        workspaceId: owner.workspace.id,
        token: owner.token,
        name: 'Ops Agent',
        // Explicitly flip both flags opposite to catalog defaults to verify caller control.
        actions: [
          { toolKey: 'vondera__get_product', requiresApproval: true },
          { toolKey: 'vondera__create_order', requiresApproval: false },
        ],
        sourceIds: [srcUrl.id, srcPdf.id, srcUrl.id],
      });

      expect(created.assignedActions).toEqual([
        {
          toolKey: 'vondera__create_order',
          integrationKey: 'vondera',
          name: 'Create Order',
          shortDescription: 'Create Order via Vondera.',
          integrationName: 'Vondera',
          sideEffect: 'write',
          availability: 'enabled',
          requiresApproval: false,
        },
        {
          toolKey: 'vondera__get_product',
          integrationKey: 'vondera',
          name: 'Get Product',
          shortDescription: 'Get Product via Vondera.',
          integrationName: 'Vondera',
          sideEffect: 'read',
          availability: 'enabled',
          requiresApproval: true,
        },
      ]);
      expect(created.assignedSources).toMatchObject([
        {
          id: srcPdf.id,
          name: 'Policy PDF',
          description: 'Rules',
          type: 'pdf',
          availability: 'ready',
        },
        {
          id: srcUrl.id,
          name: 'Docs URL',
          description: null,
          type: 'url',
          availability: 'ready',
        },
      ]);
    });

    it('derives live action availability and source status on GET detail', async () => {
      const app = createApp();
      const owner = await seedOwner({ email: 'hana@acm.com' });
      const base = `/api/v1/workspaces/${owner.workspace.id}/agents`;
      const db = getDb();

      setupActionFixture();
      await seedIntegration({
        workspaceId: owner.workspace.id,
        integrationKey: 'vondera',
        status: 'connected',
      });
      await seedIntegration({
        workspaceId: owner.workspace.id,
        integrationKey: 'shopify',
        status: 'invalid',
      });
      const srcUrl = await seedKnowledgeSource({
        workspaceId: owner.workspace.id,
        name: 'Docs URL',
        createdAt: new Date('2026-11-29T10:00:00Z'),
      });
      const srcPdf = await seedKnowledgeSource({
        workspaceId: owner.workspace.id,
        name: 'Policy PDF',
        fileType: 'pdf',
        createdAt: new Date('2026-11-29T11:00:00Z'),
      });

      const agent = await createAgentViaApi(app, {
        workspaceId: owner.workspace.id,
        token: owner.token,
        name: 'Ops Agent',
        actions: [
          { toolKey: 'vondera__get_product', requiresApproval: false },
          { toolKey: 'vondera__create_order', requiresApproval: true },
        ],
        sourceIds: [srcUrl.id, srcPdf.id],
      });

      await db.insert(workspaceActionSettings).values({
        workspaceId: owner.workspace.id,
        toolKey: 'vondera__get_product',
        enabled: false,
      });
      await db.insert(agentsActions).values([
        { agentId: agent.id, toolKey: 'shopify__list_orders', requiresApproval: false },
        { agentId: agent.id, toolKey: 'legacy__removed', requiresApproval: true },
      ]);
      await db
        .update(knowledgeSources)
        .set({ status: 'failed' })
        .where(eq(knowledgeSources.id, srcUrl.id));

      const detail = await send(app, ['get', `${base}/${agent.id}`], owner.token);
      expect(detail.status).toBe(200);
      expect(detail.body.data.assignedActions).toEqual([
        {
          toolKey: 'legacy__removed',
          integrationKey: null,
          name: null,
          shortDescription: null,
          integrationName: null,
          sideEffect: null,
          availability: 'unavailable',
          requiresApproval: true,
        },
        {
          toolKey: 'shopify__list_orders',
          integrationKey: 'shopify',
          name: 'List Orders',
          shortDescription: 'List Orders via Shopify.',
          integrationName: 'Shopify',
          sideEffect: 'read',
          availability: 'unavailable',
          requiresApproval: false,
        },
        {
          toolKey: 'vondera__create_order',
          integrationKey: 'vondera',
          name: 'Create Order',
          shortDescription: 'Create Order via Vondera.',
          integrationName: 'Vondera',
          sideEffect: 'write',
          availability: 'enabled',
          requiresApproval: true,
        },
        {
          toolKey: 'vondera__get_product',
          integrationKey: 'vondera',
          name: 'Get Product',
          shortDescription: 'Get Product via Vondera.',
          integrationName: 'Vondera',
          sideEffect: 'read',
          availability: 'disabled',
          requiresApproval: false,
        },
      ]);
      expect(detail.body.data.assignedSources).toMatchObject([
        { id: srcPdf.id, availability: 'ready' },
        { id: srcUrl.id, availability: 'failed' },
      ]);
    });

    it('localizes assignedActions display fields from Accept-Language header', async () => {
      const app = createApp();
      const owner = await seedOwner({ email: 'hana@acm.com' });
      const base = `/api/v1/workspaces/${owner.workspace.id}/agents`;

      setActionCatalog([
        makeTestActionEntry({
          toolKey: 'shopify__get_order',
          integrationKey: 'shopify',
          integrationName: 'Shopify',
          category: 'ecommerce',
          sideEffect: 'read',
          translations: {
            en: {
              name: 'Retrieve Order',
              shortDescription: 'Look up order details.',
            },
            ar: {
              name: 'استرجاع الطلب',
              shortDescription: 'عرض تفاصيل الطلب.',
            },
          },
        }),
      ]);
      await seedIntegration({
        workspaceId: owner.workspace.id,
        integrationKey: 'shopify',
        status: 'connected',
      });

      const agent = await createAgentViaApi(app, {
        workspaceId: owner.workspace.id,
        token: owner.token,
        name: 'Order Agent',
        actions: [{ toolKey: 'shopify__get_order', requiresApproval: false }],
      });

      const res = await request(app)
        .get(`${base}/${agent.id}`)
        .set('Authorization', `Bearer ${owner.token}`)
        .set('Accept-Language', 'ar');

      expect(res.status).toBe(200);
      expect(res.body.data.assignedActions).toEqual([
        {
          toolKey: 'shopify__get_order',
          integrationKey: 'shopify',
          name: 'استرجاع الطلب',
          shortDescription: 'عرض تفاصيل الطلب.',
          integrationName: 'Shopify',
          sideEffect: 'read',
          availability: 'enabled',
          requiresApproval: false,
        },
      ]);
    });

    it('rejects assigning deprecated actions and preserves existing deprecated grants as locked unavailable with labels', async () => {
      const app = createApp();
      const owner = await seedOwner({ email: 'hana@acm.com' });
      const base = `/api/v1/workspaces/${owner.workspace.id}/agents`;

      setActionCatalog([
        makeTestActionEntry({
          toolKey: 'shopify__get_order',
          integrationKey: 'shopify',
          sideEffect: 'read',
        }),
        makeTestActionEntry({
          toolKey: 'shopify__legacy_sync',
          integrationKey: 'shopify',
          integrationName: 'Shopify',
          category: 'ecommerce',
          sideEffect: 'write',
          deprecated: true,
          translations: {
            en: {
              name: 'Legacy Sync',
              shortDescription: 'Deprecated sync action.',
            },
            ar: {
              name: 'مزامنة قديمة',
              shortDescription: 'إجراء مزامنة متوقف.',
            },
          },
        }),
      ]);
      await seedIntegration({
        workspaceId: owner.workspace.id,
        integrationKey: 'shopify',
        status: 'connected',
      });

      const rejected = await send(
        app,
        [
          'post',
          base,
          {
            name: 'Deprecated Test',
            instructions: 'Help.',
            actions: [{ toolKey: 'shopify__legacy_sync', requiresApproval: false }],
          },
        ],
        owner.token,
      );
      expect(rejected.status).toBe(422);
      expect(rejected.body.error.details).toEqual([
        {
          field: 'actions',
          code: 'invalid_action',
          params: { toolKey: 'shopify__legacy_sync', reason: 'unavailable' },
        },
      ]);

      const agent = await createAgentViaApi(app, {
        workspaceId: owner.workspace.id,
        token: owner.token,
        name: 'Existing Grant Agent',
        actions: [{ toolKey: 'shopify__get_order', requiresApproval: false }],
      });
      await getDb().insert(agentsActions).values({
        agentId: agent.id,
        toolKey: 'shopify__legacy_sync',
        requiresApproval: true,
      });

      const replaced = await send(
        app,
        ['put', `${base}/${agent.id}/actions`, { actions: [] }],
        owner.token,
      );
      expect(replaced.status).toBe(200);
      expect(replaced.body.data).toEqual([
        {
          toolKey: 'shopify__legacy_sync',
          integrationKey: 'shopify',
          name: 'Legacy Sync',
          shortDescription: 'Deprecated sync action.',
          integrationName: 'Shopify',
          sideEffect: 'write',
          availability: 'unavailable',
          requiresApproval: true,
        },
      ]);
    });
  });

  describe('replacing assigned actions (PUT /actions)', () => {
    async function seedLockedActionsScenario(app: ReturnType<typeof createApp>) {
      const owner = await seedOwner({ email: 'hana@acm.com' });
      const base = `/api/v1/workspaces/${owner.workspace.id}/agents`;

      setActionCatalog([
        makeCatalogEntry('vondera__a_keep'),
        makeCatalogEntry('vondera__b_remove'),
        makeCatalogEntry('vondera__c_add', { sideEffect: 'write' }),
        makeCatalogEntry('vondera__d_disabled'),
        makeCatalogEntry('shopify__e_invalid'),
        makeCatalogEntry('stripe__f_unconnected'),
      ]);
      await seedIntegration({
        workspaceId: owner.workspace.id,
        integrationKey: 'vondera',
        status: 'connected',
      });
      await seedIntegration({
        workspaceId: owner.workspace.id,
        integrationKey: 'shopify',
        status: 'invalid',
      });
      await getDb().insert(workspaceActionSettings).values({
        workspaceId: owner.workspace.id,
        toolKey: 'vondera__d_disabled',
        enabled: false,
      });

      const agent = await createAgentViaApi(app, {
        workspaceId: owner.workspace.id,
        token: owner.token,
        name: 'Locked Agent',
      });
      await getDb()
        .insert(agentsActions)
        .values([
          { agentId: agent.id, toolKey: 'vondera__a_keep', requiresApproval: true },
          { agentId: agent.id, toolKey: 'vondera__b_remove', requiresApproval: false },
          { agentId: agent.id, toolKey: 'vondera__d_disabled', requiresApproval: false },
          { agentId: agent.id, toolKey: 'shopify__e_invalid', requiresApproval: false },
          { agentId: agent.id, toolKey: 'legacy__unknown', requiresApproval: true },
        ]);

      return { owner, agent, base };
    }

    it('rejects unknown or unconnected actions with per-item validation details', async () => {
      const app = createApp();
      const { owner, agent, base } = await seedLockedActionsScenario(app);

      const res = await send(
        app,
        [
          'put',
          `${base}/${agent.id}/actions`,
          {
            actions: [
              { toolKey: 'vondera__a_keep', requiresApproval: true },
              { toolKey: 'unlisted__tool', requiresApproval: false },
              { toolKey: 'stripe__f_unconnected', requiresApproval: true },
            ],
          },
        ],
        owner.token,
      );

      expect(res.status).toBe(422);
      expect(res.body.error.details).toEqual([
        {
          field: 'actions',
          code: 'invalid_action',
          params: { toolKey: 'unlisted__tool', reason: 'unknown' },
        },
        {
          field: 'actions',
          code: 'invalid_action',
          params: { toolKey: 'stripe__f_unconnected', reason: 'unavailable' },
        },
      ]);
    });

    it('allows re-submitting locked grants without changing their requiresApproval', async () => {
      const app = createApp();
      const { owner, agent, base } = await seedLockedActionsScenario(app);

      const res = await send(
        app,
        [
          'put',
          `${base}/${agent.id}/actions`,
          {
            actions: [
              { toolKey: 'vondera__a_keep', requiresApproval: true },
              { toolKey: 'vondera__b_remove', requiresApproval: false },
              // Attempt to flip locked grants; stored flags must remain untouched.
              { toolKey: 'vondera__d_disabled', requiresApproval: true },
              { toolKey: 'shopify__e_invalid', requiresApproval: true },
              { toolKey: 'legacy__unknown', requiresApproval: false },
            ],
          },
        ],
        owner.token,
      );

      expect(res.status).toBe(200);
      expect(
        res.body.data.map((a: { toolKey: string; requiresApproval: boolean }) => [
          a.toolKey,
          a.requiresApproval,
        ]),
      ).toEqual([
        ['legacy__unknown', true],
        ['shopify__e_invalid', false],
        ['vondera__a_keep', true],
        ['vondera__b_remove', false],
        ['vondera__d_disabled', false],
      ]);
    });

    it('replaces enabled actions, toggles requiresApproval in both directions, and preserves omitted locked grants', async () => {
      const app = createApp();
      const { owner, agent, base } = await seedLockedActionsScenario(app);

      const res = await send(
        app,
        [
          'put',
          `${base}/${agent.id}/actions`,
          {
            actions: [
              { toolKey: 'vondera__a_keep', requiresApproval: false },
              { toolKey: 'vondera__c_add', requiresApproval: false },
            ],
          },
        ],
        owner.token,
      );

      expect(res.status).toBe(200);
      expect(res.body.data).toEqual([
        {
          toolKey: 'legacy__unknown',
          integrationKey: null,
          name: null,
          shortDescription: null,
          integrationName: null,
          sideEffect: null,
          availability: 'unavailable',
          requiresApproval: true,
        },
        {
          toolKey: 'shopify__e_invalid',
          integrationKey: 'shopify',
          name: 'E Invalid',
          shortDescription: 'E Invalid via Shopify.',
          integrationName: 'Shopify',
          sideEffect: 'read',
          availability: 'unavailable',
          requiresApproval: false,
        },
        {
          toolKey: 'vondera__a_keep',
          integrationKey: 'vondera',
          name: 'A Keep',
          shortDescription: 'A Keep via Vondera.',
          integrationName: 'Vondera',
          sideEffect: 'read',
          availability: 'enabled',
          requiresApproval: false,
        },
        {
          toolKey: 'vondera__c_add',
          integrationKey: 'vondera',
          name: 'C Add',
          shortDescription: 'C Add via Vondera.',
          integrationName: 'Vondera',
          sideEffect: 'write',
          availability: 'enabled',
          requiresApproval: false,
        },
        {
          toolKey: 'vondera__d_disabled',
          integrationKey: 'vondera',
          name: 'D Disabled',
          shortDescription: 'D Disabled via Vondera.',
          integrationName: 'Vondera',
          sideEffect: 'read',
          availability: 'disabled',
          requiresApproval: false,
        },
      ]);

      const toggledOn = await send(
        app,
        [
          'put',
          `${base}/${agent.id}/actions`,
          {
            actions: [
              { toolKey: 'vondera__a_keep', requiresApproval: true },
              { toolKey: 'vondera__c_add', requiresApproval: false },
            ],
          },
        ],
        owner.token,
      );
      expect(toggledOn.status).toBe(200);
      expect(
        toggledOn.body.data.find((a: { toolKey: string }) => a.toolKey === 'vondera__a_keep')
          ?.requiresApproval,
      ).toBe(true);
    });

    it('prioritizes invalid integration status over workspace-disabled overrides', async () => {
      const app = createApp();
      const { owner, agent, base } = await seedLockedActionsScenario(app);

      await getDb()
        .update(workspacesIntegrations)
        .set({ status: 'invalid' })
        .where(
          and(
            eq(workspacesIntegrations.workspaceId, owner.workspace.id),
            eq(workspacesIntegrations.integrationKey, 'vondera'),
          ),
        );

      const detail = await send(app, ['get', `${base}/${agent.id}`], owner.token);
      expect(detail.status).toBe(200);
      expect(
        detail.body.data.assignedActions.find(
          (a: { toolKey: string }) => a.toolKey === 'vondera__d_disabled',
        ),
      ).toMatchObject({ availability: 'unavailable' });
    });
  });

  describe('replacing assigned knowledge (PUT /knowledge)', () => {
    async function seedLockedKnowledgeScenario(app: ReturnType<typeof createApp>) {
      const owner = await seedOwner({ email: 'hana@acm.com' });
      const otherWs = await insertWorkspace({ ownerId: owner.user.id, name: 'Other Studio' });
      const base = `/api/v1/workspaces/${owner.workspace.id}/agents`;
      const agent = await createAgentViaApi(app, {
        workspaceId: owner.workspace.id,
        token: owner.token,
        name: 'Knowledge Agent',
      });

      const sKeep = await seedKnowledgeSource({
        workspaceId: owner.workspace.id,
        name: 'Keep',
        fileType: 'docx',
        createdAt: new Date('2026-11-29T10:00:00Z'),
      });
      const sRemove = await seedKnowledgeSource({
        workspaceId: owner.workspace.id,
        name: 'Remove',
        createdAt: new Date('2026-11-29T11:00:00Z'),
      });
      const sAdd = await seedKnowledgeSource({
        workspaceId: owner.workspace.id,
        name: 'Add',
        fileType: 'txt',
        createdAt: new Date('2026-11-29T12:00:00Z'),
      });
      const sProc = await seedKnowledgeSource({
        workspaceId: owner.workspace.id,
        name: 'Proc',
        status: 'processing',
        createdAt: new Date('2026-11-29T13:00:00Z'),
      });
      const sFail = await seedKnowledgeSource({
        workspaceId: owner.workspace.id,
        name: 'Fail',
        fileType: 'pdf',
        status: 'failed',
        createdAt: new Date('2026-11-29T14:00:00Z'),
      });
      const sNewProc = await seedKnowledgeSource({
        workspaceId: owner.workspace.id,
        name: 'Unassigned Proc',
        status: 'processing',
        createdAt: new Date('2026-11-29T15:00:00Z'),
      });
      const sForeign = await seedKnowledgeSource({
        workspaceId: otherWs.id,
        name: 'Foreign',
        createdAt: new Date('2026-11-29T16:00:00Z'),
      });

      await getDb()
        .insert(agentsKnowledgeSources)
        .values([
          { agentId: agent.id, sourceId: sKeep.id },
          { agentId: agent.id, sourceId: sRemove.id },
          { agentId: agent.id, sourceId: sProc.id },
          { agentId: agent.id, sourceId: sFail.id },
        ]);

      return { owner, agent, base, sKeep, sRemove, sAdd, sProc, sFail, sNewProc, sForeign };
    }

    it('rejects non-ready or foreign workspace sources with per-item validation details', async () => {
      const app = createApp();
      const { owner, agent, base, sKeep, sNewProc, sForeign } =
        await seedLockedKnowledgeScenario(app);

      const res = await send(
        app,
        [
          'put',
          `${base}/${agent.id}/knowledge`,
          { sourceIds: [sKeep.id, sNewProc.id, sForeign.id] },
        ],
        owner.token,
      );

      expect(res.status).toBe(422);
      expect(res.body.error.details).toEqual([
        {
          field: 'sourceIds',
          code: 'invalid_source',
          params: { sourceId: sNewProc.id, reason: 'not_ready' },
        },
        {
          field: 'sourceIds',
          code: 'invalid_source',
          params: { sourceId: sForeign.id, reason: 'not_found' },
        },
      ]);
    });

    it('allows re-submitting already-assigned non-ready sources without triggering 422', async () => {
      const app = createApp();
      const { owner, agent, base, sKeep, sRemove, sProc, sFail } =
        await seedLockedKnowledgeScenario(app);

      const res = await send(
        app,
        [
          'put',
          `${base}/${agent.id}/knowledge`,
          { sourceIds: [sKeep.id, sRemove.id, sProc.id, sFail.id] },
        ],
        owner.token,
      );

      expect(res.status).toBe(200);
      expect(res.body.data).toHaveLength(4);
    });

    it('replaces ready sources while preserving locked processing/failed sources newest-first', async () => {
      const app = createApp();
      const { owner, agent, base, sKeep, sAdd, sProc, sFail } =
        await seedLockedKnowledgeScenario(app);

      const res = await send(
        app,
        ['put', `${base}/${agent.id}/knowledge`, { sourceIds: [sKeep.id, sAdd.id, sAdd.id] }],
        owner.token,
      );

      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject([
        { id: sFail.id, type: 'pdf', availability: 'failed' },
        { id: sProc.id, type: 'url', availability: 'processing' },
        { id: sAdd.id, type: 'txt', availability: 'ready' },
        { id: sKeep.id, type: 'docx', availability: 'ready' },
      ]);
    });
  });
});
