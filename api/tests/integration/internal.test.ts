import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createApp } from '@/app.js';
import { getDb } from '@/config/db.js';
import { getConfig } from '@/config/env.js';
import { getLogger } from '@/config/logger.js';
import { agents, agentsActions, workspacesChannels } from '@/database/agents.js';
import { conversations, executions } from '@/database/conversations.js';
import { workspaceActionSettings, workspacesIntegrations } from '@/database/integrations.js';
import { ACTION_CATALOG_VERSION, setActionCatalog } from '@/modules/actions/action-catalog.js';
import type { ActionCatalogEntry } from '@/modules/actions/action-catalog.js';
import { MAX_EXECUTION_RESULT_BYTES } from '@/modules/internal/internal.constants.js';
import { registerProviderExecutor } from '@/modules/integrations/provider-registry.js';
import type { ProviderToolExecutor } from '@/modules/integrations/provider-registry.js';
import { makeTestActionEntry } from '../helpers/test-action-catalog.js';
import { createTestRuntime, seedOwner } from '../helpers/test-runtime.js';
import type { TestRuntime } from '../helpers/test-runtime.js';

const TEST_CATALOG: readonly ActionCatalogEntry[] = [
  makeTestActionEntry({
    toolKey: 'shopify__refund_order',
    integrationKey: 'shopify',
    integrationName: 'Shopify',
    category: 'ecommerce',
    sideEffect: 'write',
    llmDescription: 'Issue a refund for a paid Shopify order.',
    inputSchema: z.strictObject({
      orderId: z.string().trim().min(1),
      amount: z.number().positive(),
    }),
    version: 2,
    deprecated: false,
  }),
  makeTestActionEntry({
    toolKey: 'shopify__get_order',
    integrationKey: 'shopify',
    integrationName: 'Shopify',
    category: 'ecommerce',
    sideEffect: 'read',
    llmDescription: 'Fetch a Shopify order by order ID.',
    inputSchema: z.strictObject({
      orderId: z.string().trim().min(1),
    }),
    version: 1,
    deprecated: false,
  }),
  makeTestActionEntry({
    toolKey: 'shopify__legacy_sync',
    integrationKey: 'shopify',
    integrationName: 'Shopify',
    category: 'ecommerce',
    sideEffect: 'write',
    llmDescription: 'Legacy deprecated Shopify sync.',
    inputSchema: z.strictObject({}),
    version: 1,
    deprecated: true,
  }),
  makeTestActionEntry({
    toolKey: 'crm__get_contact',
    integrationKey: 'crm',
    integrationName: 'CRM Core',
    category: 'crm',
    sideEffect: 'read',
    llmDescription: 'Fetch a CRM contact by ID.',
    inputSchema: z.strictObject({
      contactId: z.string().trim().min(1),
    }),
    version: 1,
    deprecated: false,
  }),
];

interface SeededToolFixture {
  workspaceId: number;
  agentId: number;
  conversationId: number;
}

describe('Internal AI Service HTTP integration (/internal/*)', () => {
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

  async function seedToolFixture(input?: {
    email?: string;
    connectionStatus?: 'connected' | 'invalid' | null;
    grantedTools?: string[];
    disabledTools?: string[];
  }): Promise<SeededToolFixture> {
    const owner = await seedOwner({ email: input?.email ?? 'owner@example.com' });

    const [agent] = await getDb()
      .insert(agents)
      .values({
        workspaceId: owner.workspace.id,
        name: 'Support Bot',
        instructions: 'Help customers.',
      })
      .returning({ id: agents.id });

    const [channel] = await getDb()
      .insert(workspacesChannels)
      .values({
        workspaceId: owner.workspace.id,
        channelType: 'widget',
        name: 'Web Widget',
        agentId: agent.id,
      })
      .returning({ id: workspacesChannels.id });

    const [conversation] = await getDb()
      .insert(conversations)
      .values({
        workspaceId: owner.workspace.id,
        agentId: agent.id,
        channelId: channel.id,
      })
      .returning({ id: conversations.id });

    const connectionStatus =
      input?.connectionStatus === undefined ? 'connected' : input.connectionStatus;
    if (connectionStatus !== null) {
      await getDb()
        .insert(workspacesIntegrations)
        .values({
          workspaceId: owner.workspace.id,
          integrationKey: 'shopify',
          externalAccountId: `acct-${owner.workspace.id}-shopify`,
          encryptedCredentials: 'enc-secret',
          status: connectionStatus,
        });
    }

    const grantedTools = input?.grantedTools ?? ['shopify__get_order', 'shopify__refund_order'];
    if (grantedTools.length > 0) {
      await getDb()
        .insert(agentsActions)
        .values(
          grantedTools.map((toolKey) => ({
            agentId: agent.id,
            toolKey,
            requiresApproval: false,
          })),
        );
    }

    for (const toolKey of input?.disabledTools ?? []) {
      await getDb().insert(workspaceActionSettings).values({
        workspaceId: owner.workspace.id,
        toolKey,
        enabled: false,
        updatedBy: owner.user.id,
      });
    }

    return {
      workspaceId: owner.workspace.id,
      agentId: agent.id,
      conversationId: conversation.id,
    };
  }

  function callToolRequest(
    app: ReturnType<typeof createApp>,
    workspaceId: number,
    body: Record<string, unknown>,
    token: string = getConfig().AI_IDENTITY_TOKEN,
  ) {
    return request(app)
      .post(`/internal/workspaces/${workspaceId}/tools/call`)
      .set('Authorization', `Bearer ${token}`)
      .send(body);
  }

  describe('GET /internal/catalog', () => {
    it('rejects missing, malformed, and wrong AI_IDENTITY_TOKEN with 401 UNAUTHENTICATED', async () => {
      const app = createApp();
      const validToken = getConfig().AI_IDENTITY_TOKEN;

      const cases: Array<[string, string | undefined]> = [
        ['missing header', undefined],
        ['wrong scheme', `Basic ${validToken}`],
        ['wrong token', 'Bearer wrong-ai-token'],
      ];

      for (const [label, authHeader] of cases) {
        const req = request(app).get('/internal/catalog');
        if (authHeader !== undefined) {
          req.set('Authorization', authHeader);
        }
        const res = await req;
        expect(res.status, label).toBe(401);
        expect(res.body, label).toEqual({ error: { code: 'UNAUTHENTICATED' } });
      }
    });

    it('rejects invalid full query value and extra query keys with 422 VALIDATION_ERROR', async () => {
      const app = createApp();
      const token = getConfig().AI_IDENTITY_TOKEN;

      const badValue = await request(app)
        .get('/internal/catalog?full=yes')
        .set('Authorization', `Bearer ${token}`);
      expect(badValue.status).toBe(422);
      expect(badValue.body.error.code).toBe('VALIDATION_ERROR');
      expect(badValue.body.error.details).toEqual([
        expect.objectContaining({ field: 'full', code: 'invalid_value' }),
      ]);

      const extraKey = await request(app)
        .get('/internal/catalog?full=false&extra=1')
        .set('Authorization', `Bearer ${token}`);
      expect(extraKey.status).toBe(422);
      expect(extraKey.body.error.code).toBe('VALIDATION_ERROR');
      expect(extraKey.body.error.details).toEqual([
        expect.objectContaining({ code: 'unrecognized_keys' }),
      ]);
    });

    it('returns sorted non-deprecated tools with exact 7 contract fields when full is omitted or false', async () => {
      const app = createApp();
      const token = getConfig().AI_IDENTITY_TOKEN;

      for (const path of ['/internal/catalog', '/internal/catalog?full=false']) {
        const res = await request(app).get(path).set('Authorization', `Bearer ${token}`);

        expect(res.status, path).toBe(200);
        expect(res.body.catalog_version).toBe(ACTION_CATALOG_VERSION);
        expect(res.body.tools.map((t: { tool_key: string }) => t.tool_key)).toEqual([
          'crm__get_contact',
          'shopify__get_order',
          'shopify__refund_order',
        ]);

        const getOrder = res.body.tools[1];
        expect(Object.keys(getOrder).sort()).toEqual([
          'deprecated',
          'description',
          'input_schema',
          'integration_key',
          'side_effect',
          'tool_key',
          'version',
        ]);
        expect(getOrder).toEqual({
          tool_key: 'shopify__get_order',
          integration_key: 'shopify',
          description: 'Fetch a Shopify order by order ID.',
          input_schema: {
            type: 'object',
            properties: {
              orderId: { type: 'string', minLength: 1 },
            },
            required: ['orderId'],
            additionalProperties: false,
          },
          side_effect: 'read-only',
          version: 1,
          deprecated: false,
        });
        expect(getOrder.input_schema).not.toHaveProperty('$schema');
        expect(getOrder).not.toHaveProperty('result_summary_template');
        expect(getOrder).not.toHaveProperty('effect_summary_template');

        expect(res.body.tools[2]).toMatchObject({
          tool_key: 'shopify__refund_order',
          side_effect: 'side-effecting',
          version: 2,
          deprecated: false,
        });
      }
    });

    it('includes deprecated tools when full=true', async () => {
      const app = createApp();
      const token = getConfig().AI_IDENTITY_TOKEN;

      const res = await request(app)
        .get('/internal/catalog?full=true')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.tools.map((t: { tool_key: string }) => t.tool_key)).toEqual([
        'crm__get_contact',
        'shopify__get_order',
        'shopify__legacy_sync',
        'shopify__refund_order',
      ]);
      expect(res.body.tools[2]).toMatchObject({
        tool_key: 'shopify__legacy_sync',
        side_effect: 'side-effecting',
        deprecated: true,
      });
    });
  });

  describe('POST /internal/workspaces/:workspaceId/tools/call — auth & pre-execution checks', () => {
    it('enforces AI_IDENTITY_TOKEN with 401 UNAUTHENTICATED', async () => {
      const app = createApp();

      const res = await request(app)
        .post('/internal/workspaces/1/tools/call')
        .set('Authorization', 'Bearer wrong-token')
        .send({
          agentId: 1,
          conversationId: 1,
          integrationKey: 'shopify',
          toolKey: 'shopify__get_order',
          arguments: { orderId: '1042' },
          idempotencyKey: 'idem-unauth',
        });

      expect(res.status).toBe(401);
      expect(res.body).toEqual({ error: { code: 'UNAUTHENTICATED' } });
    });

    it('returns 404 for missing workspace, missing/other-workspace agent, and missing/other-agent conversation with zero execution rows', async () => {
      const app = createApp();
      const fixtureA = await seedToolFixture({ email: 'a@example.com' });
      const fixtureB = await seedToolFixture({ email: 'b@example.com' });

      // Second agent in workspace A to test other-agent conversation isolation.
      const [otherAgentInA] = await getDb()
        .insert(agents)
        .values({
          workspaceId: fixtureA.workspaceId,
          name: 'Other Bot',
          instructions: 'Other instructions.',
        })
        .returning({ id: agents.id });

      const cases: Array<{
        label: string;
        workspaceId: number;
        agentId: number;
        conversationId: number;
        resource: string;
      }> = [
        {
          label: 'missing workspace',
          workspaceId: 999_999,
          agentId: fixtureA.agentId,
          conversationId: fixtureA.conversationId,
          resource: 'workspace',
        },
        {
          label: 'missing agent',
          workspaceId: fixtureA.workspaceId,
          agentId: 999_999,
          conversationId: fixtureA.conversationId,
          resource: 'agent',
        },
        {
          label: 'agent in other workspace',
          workspaceId: fixtureA.workspaceId,
          agentId: fixtureB.agentId,
          conversationId: fixtureB.conversationId,
          resource: 'agent',
        },
        {
          label: 'missing conversation',
          workspaceId: fixtureA.workspaceId,
          agentId: fixtureA.agentId,
          conversationId: 999_999,
          resource: 'conversation',
        },
        {
          label: 'conversation belongs to another agent',
          workspaceId: fixtureA.workspaceId,
          agentId: otherAgentInA.id,
          conversationId: fixtureA.conversationId,
          resource: 'conversation',
        },
      ];

      for (const c of cases) {
        const res = await callToolRequest(app, c.workspaceId, {
          agentId: c.agentId,
          conversationId: c.conversationId,
          integrationKey: 'shopify',
          toolKey: 'shopify__get_order',
          arguments: { orderId: '1042' },
          idempotencyKey: `idem-${c.label}`,
        });

        expect(res.status, c.label).toBe(404);
        expect(res.body, c.label).toEqual({
          error: { code: 'NOT_FOUND', details: [{ resource: c.resource }] },
        });
      }

      const rows = await getDb().select().from(executions);
      expect(rows).toHaveLength(0);
    });

    it('returns 422 VALIDATION_ERROR or ACTION_UNAVAILABLE before creating any execution row', async () => {
      const app = createApp();
      const fixture = await seedToolFixture({
        grantedTools: ['shopify__get_order'],
        disabledTools: ['shopify__get_order'],
      });

      const unknownTool = await callToolRequest(app, fixture.workspaceId, {
        agentId: fixture.agentId,
        conversationId: fixture.conversationId,
        integrationKey: 'shopify',
        toolKey: 'shopify__does_not_exist',
        arguments: {},
        idempotencyKey: 'idem-unknown',
      });
      expect(unknownTool.status).toBe(422);
      expect(unknownTool.body).toEqual({
        error: {
          code: 'VALIDATION_ERROR',
          details: [{ field: 'toolKey', code: 'invalid_value' }],
        },
      });

      const deprecatedTool = await callToolRequest(app, fixture.workspaceId, {
        agentId: fixture.agentId,
        conversationId: fixture.conversationId,
        integrationKey: 'shopify',
        toolKey: 'shopify__legacy_sync',
        arguments: {},
        idempotencyKey: 'idem-deprecated',
      });
      expect(deprecatedTool.status).toBe(422);
      expect(deprecatedTool.body).toEqual({
        error: {
          code: 'VALIDATION_ERROR',
          details: [{ field: 'toolKey', code: 'invalid_value' }],
        },
      });

      const mismatchedIntegration = await callToolRequest(app, fixture.workspaceId, {
        agentId: fixture.agentId,
        conversationId: fixture.conversationId,
        integrationKey: 'crm',
        toolKey: 'shopify__get_order',
        arguments: { orderId: '1042' },
        idempotencyKey: 'idem-mismatch',
      });
      expect(mismatchedIntegration.status).toBe(422);
      expect(mismatchedIntegration.body).toEqual({
        error: {
          code: 'VALIDATION_ERROR',
          details: [{ field: 'integrationKey', code: 'invalid_value' }],
        },
      });

      const invalidArgs = await callToolRequest(app, fixture.workspaceId, {
        agentId: fixture.agentId,
        conversationId: fixture.conversationId,
        integrationKey: 'shopify',
        toolKey: 'shopify__get_order',
        arguments: { orderId: '' },
        idempotencyKey: 'idem-bad-args',
      });
      expect(invalidArgs.status).toBe(422);
      expect(invalidArgs.body).toEqual({
        error: {
          code: 'VALIDATION_ERROR',
          details: [{ field: 'arguments.orderId', code: 'too_small' }],
        },
      });

      const ungranted = await callToolRequest(app, fixture.workspaceId, {
        agentId: fixture.agentId,
        conversationId: fixture.conversationId,
        integrationKey: 'shopify',
        toolKey: 'shopify__refund_order',
        arguments: { orderId: '1042', amount: 50 },
        idempotencyKey: 'idem-ungranted',
      });
      expect(ungranted.status).toBe(422);
      expect(ungranted.body).toEqual({ error: { code: 'ACTION_UNAVAILABLE' } });

      const disabled = await callToolRequest(app, fixture.workspaceId, {
        agentId: fixture.agentId,
        conversationId: fixture.conversationId,
        integrationKey: 'shopify',
        toolKey: 'shopify__get_order',
        arguments: { orderId: '1042' },
        idempotencyKey: 'idem-disabled',
      });
      expect(disabled.status).toBe(422);
      expect(disabled.body).toEqual({ error: { code: 'ACTION_UNAVAILABLE' } });

      const rows = await getDb().select().from(executions);
      expect(rows).toHaveLength(0);
    });
  });

  describe('POST /internal/workspaces/:workspaceId/tools/call — provider outcomes & finalization', () => {
    it('executes successfully, persists validated arguments, result, and finishedAt, and returns 200', async () => {
      const app = createApp();
      const fixture = await seedToolFixture();

      const executor = vi.fn<ProviderToolExecutor>(async (req) => ({
        ok: true,
        result: { orderId: req.arguments.orderId, status: 'paid' },
      }));
      registerProviderExecutor('shopify', executor);

      const res = await callToolRequest(app, fixture.workspaceId, {
        agentId: fixture.agentId,
        conversationId: fixture.conversationId,
        integrationKey: 'shopify',
        toolKey: 'shopify__get_order',
        arguments: { orderId: '  1042  ' },
        idempotencyKey: 'idem-success-1',
      });

      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        data: {
          execution: {
            id: expect.any(Number),
            status: 'succeeded',
            result: { orderId: '1042', status: 'paid' },
          },
        },
      });
      expect(executor).toHaveBeenCalledTimes(1);
      expect(executor).toHaveBeenCalledWith(
        expect.objectContaining({
          workspaceId: fixture.workspaceId,
          integrationKey: 'shopify',
          toolKey: 'shopify__get_order',
          arguments: { orderId: '1042' },
        }),
      );

      const [row] = await getDb()
        .select()
        .from(executions)
        .where(eq(executions.id, res.body.data.execution.id));
      expect(row).toMatchObject({
        status: 'succeeded',
        toolArguments: { orderId: '1042' },
        result: { orderId: '1042', status: 'paid' },
        errorCode: null,
        errorMessage: null,
        retryable: null,
      });
      expect(row?.finishedAt).toBeInstanceOf(Date);
    });

    it('fails with integration_not_connected without invoking provider when connection is missing or invalid', async () => {
      const app = createApp();
      const missingConn = await seedToolFixture({
        email: 'missing@example.com',
        connectionStatus: null,
      });
      const invalidConn = await seedToolFixture({
        email: 'invalid@example.com',
        connectionStatus: 'invalid',
      });

      const executor = vi.fn<ProviderToolExecutor>(async () => ({ ok: true, result: {} }));
      registerProviderExecutor('shopify', executor);

      for (const [label, fixture] of [
        ['missing connection', missingConn],
        ['invalid connection', invalidConn],
      ] as const) {
        const res = await callToolRequest(app, fixture.workspaceId, {
          agentId: fixture.agentId,
          conversationId: fixture.conversationId,
          integrationKey: 'shopify',
          toolKey: 'shopify__get_order',
          arguments: { orderId: '1042' },
          idempotencyKey: `idem-${label}`,
        });

        expect(res.status, label).toBe(200);
        expect(res.body, label).toEqual({
          data: {
            execution: {
              id: expect.any(Number),
              status: 'failed',
              error: {
                code: 'integration_not_connected',
                message: 'Integration is not connected',
                retryable: false,
              },
            },
          },
        });

        const [row] = await getDb()
          .select()
          .from(executions)
          .where(eq(executions.id, res.body.data.execution.id));
        expect(row?.status, label).toBe('failed');
        expect(row?.errorCode, label).toBe('integration_not_connected');
        expect(row?.retryable, label).toBe(false);
        expect(row?.finishedAt, label).toBeInstanceOf(Date);
      }

      expect(executor).not.toHaveBeenCalled();
    });

    it('handles provider not_connected without retrying or invalidating the connection', async () => {
      const app = createApp();
      const fixture = await seedToolFixture();

      const executor = vi.fn<ProviderToolExecutor>(async () => ({
        ok: false,
        kind: 'not_connected',
        message: 'Workspace credentials missing in vault',
      }));
      registerProviderExecutor('shopify', executor);

      const res = await callToolRequest(app, fixture.workspaceId, {
        agentId: fixture.agentId,
        conversationId: fixture.conversationId,
        integrationKey: 'shopify',
        toolKey: 'shopify__get_order',
        arguments: { orderId: '1042' },
        idempotencyKey: 'idem-not-connected-outcome',
      });

      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        data: {
          execution: {
            id: expect.any(Number),
            status: 'failed',
            error: {
              code: 'integration_not_connected',
              message: 'Workspace credentials missing in vault',
              retryable: false,
            },
          },
        },
      });
      expect(executor).toHaveBeenCalledTimes(1);

      const [connection] = await getDb()
        .select()
        .from(workspacesIntegrations)
        .where(eq(workspacesIntegrations.workspaceId, fixture.workspaceId));
      expect(connection?.status).toBe('connected');
    });

    it('marks connection invalid on auth_failed with zero retries and returns integration_not_connected', async () => {
      const app = createApp();
      const fixture = await seedToolFixture();

      const executor = vi.fn<ProviderToolExecutor>(async () => ({
        ok: false,
        kind: 'auth_failed',
        message: 'Shopify token revoked (401)',
      }));
      registerProviderExecutor('shopify', executor);

      const res = await callToolRequest(app, fixture.workspaceId, {
        agentId: fixture.agentId,
        conversationId: fixture.conversationId,
        integrationKey: 'shopify',
        toolKey: 'shopify__get_order',
        arguments: { orderId: '1042' },
        idempotencyKey: 'idem-auth-failed',
      });

      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        data: {
          execution: {
            id: expect.any(Number),
            status: 'failed',
            error: {
              code: 'integration_not_connected',
              message: 'Shopify token revoked (401)',
              retryable: false,
            },
          },
        },
      });
      expect(executor).toHaveBeenCalledTimes(1);

      const [connection] = await getDb()
        .select()
        .from(workspacesIntegrations)
        .where(eq(workspacesIntegrations.workspaceId, fixture.workspaceId));
      expect(connection?.status).toBe('invalid');

      const [row] = await getDb()
        .select()
        .from(executions)
        .where(eq(executions.id, res.body.data.execution.id));
      expect(row?.status).toBe('failed');
      expect(row?.errorCode).toBe('integration_not_connected');
      expect(row?.retryable).toBe(false);
      expect(row?.finishedAt).toBeInstanceOf(Date);
    });

    it('finalizes terminal and unexpected throws as retryable=false without leaking raw exception or arguments', async () => {
      const app = createApp();
      const fixture = await seedToolFixture();
      const errorSpy = vi.spyOn(getLogger(), 'error');

      const executor = vi
        .fn<ProviderToolExecutor>()
        .mockResolvedValueOnce({
          ok: false,
          kind: 'terminal',
          code: 'ORDER_NOT_FOUND',
          message: 'Order 1042 does not exist',
        })
        .mockRejectedValueOnce(new Error('raw-provider-secret-crash'));
      registerProviderExecutor('shopify', executor);

      const terminalRes = await callToolRequest(app, fixture.workspaceId, {
        agentId: fixture.agentId,
        conversationId: fixture.conversationId,
        integrationKey: 'shopify',
        toolKey: 'shopify__get_order',
        arguments: { orderId: '1042' },
        idempotencyKey: 'idem-terminal',
      });
      expect(terminalRes.status).toBe(200);
      expect(terminalRes.body.data.execution).toEqual({
        id: expect.any(Number),
        status: 'failed',
        error: {
          code: 'ORDER_NOT_FOUND',
          message: 'Order 1042 does not exist',
          retryable: false,
        },
      });

      const throwRes = await callToolRequest(app, fixture.workspaceId, {
        agentId: fixture.agentId,
        conversationId: fixture.conversationId,
        integrationKey: 'shopify',
        toolKey: 'shopify__get_order',
        arguments: { orderId: 'secret-arg-999' },
        idempotencyKey: 'idem-throw',
      });
      expect(throwRes.status).toBe(200);
      expect(throwRes.body.data.execution).toEqual({
        id: expect.any(Number),
        status: 'failed',
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Unexpected tool execution error',
          retryable: false,
        },
      });
      expect(JSON.stringify(throwRes.body)).not.toContain('raw-provider-secret-crash');
      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(errorSpy.mock.calls)).not.toContain('secret-arg-999');

      const [throwRow] = await getDb()
        .select()
        .from(executions)
        .where(eq(executions.id, throwRes.body.data.execution.id));
      expect(throwRow?.status).toBe('failed');
      expect(throwRow?.errorCode).toBe('INTERNAL_ERROR');
      expect(throwRow?.finishedAt).toBeInstanceOf(Date);
    });

    it('falls back to failed INTERNAL_ERROR when provider result cannot be persisted as PostgreSQL JSONB', async () => {
      const app = createApp();
      const fixture = await seedToolFixture();
      const errorSpy = vi.spyOn(getLogger(), 'error');

      // PostgreSQL jsonb rejects NUL bytes (\u0000) with SQLSTATE 22P05.
      registerProviderExecutor('shopify', async () => ({
        ok: true,
        result: { raw: 'corrupt\u0000payload' },
      }));

      const res = await callToolRequest(app, fixture.workspaceId, {
        agentId: fixture.agentId,
        conversationId: fixture.conversationId,
        integrationKey: 'shopify',
        toolKey: 'shopify__get_order',
        arguments: { orderId: '1042' },
        idempotencyKey: 'idem-unpersistable-jsonb',
      });

      expect(res.status).toBe(200);
      expect(res.body.data.execution).toEqual({
        id: expect.any(Number),
        status: 'failed',
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Unexpected tool execution error',
          retryable: false,
        },
      });
      expect(errorSpy).toHaveBeenCalledTimes(1);

      const [row] = await getDb()
        .select()
        .from(executions)
        .where(eq(executions.id, res.body.data.execution.id));
      expect(row).toMatchObject({
        status: 'failed',
        result: null,
        errorCode: 'INTERNAL_ERROR',
        retryable: false,
      });
      expect(row?.finishedAt).toBeInstanceOf(Date);
    });

    it('rejects oversized provider results above MAX_EXECUTION_RESULT_BYTES with RESULT_TOO_LARGE without storing payload', async () => {
      const app = createApp();
      const fixture = await seedToolFixture();
      const warnSpy = vi.spyOn(getLogger(), 'warn');

      registerProviderExecutor('shopify', async () => ({
        ok: true,
        result: { blob: 'x'.repeat(MAX_EXECUTION_RESULT_BYTES + 1) },
      }));

      const res = await callToolRequest(app, fixture.workspaceId, {
        agentId: fixture.agentId,
        conversationId: fixture.conversationId,
        integrationKey: 'shopify',
        toolKey: 'shopify__get_order',
        arguments: { orderId: '1042' },
        idempotencyKey: 'idem-oversized-result',
      });

      expect(res.status).toBe(200);
      expect(res.body.data.execution).toEqual({
        id: expect.any(Number),
        status: 'failed',
        error: {
          code: 'RESULT_TOO_LARGE',
          message: 'Tool execution result exceeded maximum allowed size',
          retryable: false,
        },
      });
      expect(warnSpy).toHaveBeenCalledTimes(1);

      const [row] = await getDb()
        .select()
        .from(executions)
        .where(eq(executions.id, res.body.data.execution.id));
      expect(row).toMatchObject({
        status: 'failed',
        result: null,
        errorCode: 'RESULT_TOO_LARGE',
        retryable: false,
      });
      expect(row?.finishedAt).toBeInstanceOf(Date);
    });

    it('retries transient provider errors and succeeds when a later attempt returns ok', async () => {
      const app = createApp();
      const fixture = await seedToolFixture();

      const executor = vi
        .fn<ProviderToolExecutor>()
        .mockResolvedValueOnce({
          ok: false,
          kind: 'transient',
          code: 'PROVIDER_503',
          message: 'Temporary outage',
        })
        .mockResolvedValueOnce({
          ok: true,
          result: { orderId: '1042', recovered: true },
        });
      registerProviderExecutor('shopify', executor);

      const res = await callToolRequest(app, fixture.workspaceId, {
        agentId: fixture.agentId,
        conversationId: fixture.conversationId,
        integrationKey: 'shopify',
        toolKey: 'shopify__get_order',
        arguments: { orderId: '1042' },
        idempotencyKey: 'idem-transient-recover',
      });

      expect(res.status).toBe(200);
      expect(res.body.data.execution).toEqual({
        id: expect.any(Number),
        status: 'succeeded',
        result: { orderId: '1042', recovered: true },
      });
      expect(executor).toHaveBeenCalledTimes(2);
    });
  });

  describe('POST /internal/workspaces/:workspaceId/tools/call — idempotency', () => {
    it('deduplicates side-effecting calls while running (202) and replays stored terminal succeeded/failed results without re-invoking provider', async () => {
      const app = createApp();
      const fixture = await seedToolFixture();

      // 1. Existing running row -> 202
      const [runningRow] = await getDb()
        .insert(executions)
        .values({
          workspaceId: fixture.workspaceId,
          agentId: fixture.agentId,
          conversationId: fixture.conversationId,
          integrationKey: 'shopify',
          toolKey: 'shopify__refund_order',
          toolArguments: { orderId: '1042', amount: 25 },
          idempotencyKey: 'idem-write-running',
          status: 'running',
        })
        .returning({ id: executions.id });

      const executor = vi.fn<ProviderToolExecutor>();
      registerProviderExecutor('shopify', executor);

      const runningRes = await callToolRequest(app, fixture.workspaceId, {
        agentId: fixture.agentId,
        conversationId: fixture.conversationId,
        integrationKey: 'shopify',
        toolKey: 'shopify__refund_order',
        arguments: { orderId: '1042', amount: 25 },
        idempotencyKey: 'idem-write-running',
      });
      expect(runningRes.status).toBe(202);
      expect(runningRes.body).toEqual({
        data: { execution: { id: runningRow.id, status: 'running' } },
      });
      expect(executor).not.toHaveBeenCalled();

      // 2. Succeeded write -> duplicate returns stored result without calling provider again.
      executor.mockResolvedValueOnce({ ok: true, result: { refundId: 'ref_1' } });

      const firstSuccess = await callToolRequest(app, fixture.workspaceId, {
        agentId: fixture.agentId,
        conversationId: fixture.conversationId,
        integrationKey: 'shopify',
        toolKey: 'shopify__refund_order',
        arguments: { orderId: '1042', amount: 25 },
        idempotencyKey: 'idem-write-success',
      });
      expect(firstSuccess.status).toBe(200);

      const replaySuccess = await callToolRequest(app, fixture.workspaceId, {
        agentId: fixture.agentId,
        conversationId: fixture.conversationId,
        integrationKey: 'shopify',
        toolKey: 'shopify__refund_order',
        arguments: { orderId: '1042', amount: 25 },
        idempotencyKey: 'idem-write-success',
      });
      expect(replaySuccess.status).toBe(200);
      expect(replaySuccess.body).toEqual(firstSuccess.body);
      expect(executor).toHaveBeenCalledTimes(1);

      // 3. Failed write -> duplicate returns stored error without calling provider again.
      executor.mockResolvedValueOnce({
        ok: false,
        kind: 'terminal',
        code: 'ALREADY_REFUNDED',
        message: 'Order was already refunded',
      });

      const firstFail = await callToolRequest(app, fixture.workspaceId, {
        agentId: fixture.agentId,
        conversationId: fixture.conversationId,
        integrationKey: 'shopify',
        toolKey: 'shopify__refund_order',
        arguments: { orderId: '1042', amount: 25 },
        idempotencyKey: 'idem-write-fail',
      });
      expect(firstFail.status).toBe(200);

      const replayFail = await callToolRequest(app, fixture.workspaceId, {
        agentId: fixture.agentId,
        conversationId: fixture.conversationId,
        integrationKey: 'shopify',
        toolKey: 'shopify__refund_order',
        arguments: { orderId: '1042', amount: 25 },
        idempotencyKey: 'idem-write-fail',
      });
      expect(replayFail.status).toBe(200);
      expect(replayFail.body).toEqual(firstFail.body);
      expect(executor).toHaveBeenCalledTimes(2);
    });

    it('deduplicates read-only calls only while running (202) and resets & executes live after succeeded or failed', async () => {
      const app = createApp();
      const fixture = await seedToolFixture();

      // 1. Existing running read-only row -> 202
      const [runningRow] = await getDb()
        .insert(executions)
        .values({
          workspaceId: fixture.workspaceId,
          agentId: fixture.agentId,
          conversationId: fixture.conversationId,
          integrationKey: 'shopify',
          toolKey: 'shopify__get_order',
          toolArguments: { orderId: '1042' },
          idempotencyKey: 'idem-read-running',
          status: 'running',
        })
        .returning({ id: executions.id });

      const executor = vi
        .fn<ProviderToolExecutor>()
        .mockResolvedValueOnce({ ok: true, result: { version: 1 } })
        .mockResolvedValueOnce({ ok: true, result: { version: 2 } })
        .mockResolvedValueOnce({
          ok: false,
          kind: 'terminal',
          code: 'TEMP_LOOKUP_FAIL',
          message: 'Lookup error',
        })
        .mockResolvedValueOnce({ ok: true, result: { version: 3 } });
      registerProviderExecutor('shopify', executor);

      const runningRes = await callToolRequest(app, fixture.workspaceId, {
        agentId: fixture.agentId,
        conversationId: fixture.conversationId,
        integrationKey: 'shopify',
        toolKey: 'shopify__get_order',
        arguments: { orderId: '1042' },
        idempotencyKey: 'idem-read-running',
      });
      expect(runningRes.status).toBe(202);
      expect(runningRes.body).toEqual({
        data: { execution: { id: runningRow.id, status: 'running' } },
      });
      expect(executor).not.toHaveBeenCalled();

      // 2. After succeeded, same idempotencyKey resets the row and runs live.
      const firstRead = await callToolRequest(app, fixture.workspaceId, {
        agentId: fixture.agentId,
        conversationId: fixture.conversationId,
        integrationKey: 'shopify',
        toolKey: 'shopify__get_order',
        arguments: { orderId: '1042' },
        idempotencyKey: 'idem-read-live',
      });
      expect(firstRead.status).toBe(200);
      expect(firstRead.body.data.execution.result).toEqual({ version: 1 });

      const secondRead = await callToolRequest(app, fixture.workspaceId, {
        agentId: fixture.agentId,
        conversationId: fixture.conversationId,
        integrationKey: 'shopify',
        toolKey: 'shopify__get_order',
        arguments: { orderId: '1042' },
        idempotencyKey: 'idem-read-live',
      });
      expect(secondRead.status).toBe(200);
      expect(secondRead.body.data.execution).toEqual({
        id: firstRead.body.data.execution.id,
        status: 'succeeded',
        result: { version: 2 },
      });

      // 3. After failed, same idempotencyKey resets the row and runs live again.
      const failedRead = await callToolRequest(app, fixture.workspaceId, {
        agentId: fixture.agentId,
        conversationId: fixture.conversationId,
        integrationKey: 'shopify',
        toolKey: 'shopify__get_order',
        arguments: { orderId: '1042' },
        idempotencyKey: 'idem-read-after-fail',
      });
      expect(failedRead.status).toBe(200);
      expect(failedRead.body.data.execution.status).toBe('failed');

      const recoveredRead = await callToolRequest(app, fixture.workspaceId, {
        agentId: fixture.agentId,
        conversationId: fixture.conversationId,
        integrationKey: 'shopify',
        toolKey: 'shopify__get_order',
        arguments: { orderId: '1042' },
        idempotencyKey: 'idem-read-after-fail',
      });
      expect(recoveredRead.status).toBe(200);
      expect(recoveredRead.body.data.execution).toEqual({
        id: failedRead.body.data.execution.id,
        status: 'succeeded',
        result: { version: 3 },
      });
      expect(executor).toHaveBeenCalledTimes(4);
    });

    it('rejects reusing an idempotencyKey for a different tool with 409 CONFLICT without overwriting the original execution', async () => {
      const app = createApp();
      const fixture = await seedToolFixture();

      const executor = vi.fn<ProviderToolExecutor>(async () => ({
        ok: true,
        result: { refundId: 'ref_protected' },
      }));
      registerProviderExecutor('shopify', executor);

      const writeRes = await callToolRequest(app, fixture.workspaceId, {
        agentId: fixture.agentId,
        conversationId: fixture.conversationId,
        integrationKey: 'shopify',
        toolKey: 'shopify__refund_order',
        arguments: { orderId: '1042', amount: 25 },
        idempotencyKey: 'idem-cross-tool-collision',
      });
      expect(writeRes.status).toBe(200);
      const originalExecutionId = writeRes.body.data.execution.id;

      // Reusing the write execution's idempotencyKey with a read tool must not reset or overwrite it.
      const collisionRes = await callToolRequest(app, fixture.workspaceId, {
        agentId: fixture.agentId,
        conversationId: fixture.conversationId,
        integrationKey: 'shopify',
        toolKey: 'shopify__get_order',
        arguments: { orderId: '1042' },
        idempotencyKey: 'idem-cross-tool-collision',
      });
      expect(collisionRes.status).toBe(409);
      expect(collisionRes.body).toEqual({ error: { code: 'CONFLICT' } });
      expect(executor).toHaveBeenCalledTimes(1);

      const [persisted] = await getDb()
        .select()
        .from(executions)
        .where(eq(executions.id, originalExecutionId));
      expect(persisted).toMatchObject({
        toolKey: 'shopify__refund_order',
        status: 'succeeded',
        result: { refundId: 'ref_protected' },
      });
    });

    it('replays a completed write receipt even after the action is disabled, while blocking live read re-runs with 422 ACTION_UNAVAILABLE', async () => {
      const app = createApp();
      const fixture = await seedToolFixture();

      const executor = vi
        .fn<ProviderToolExecutor>()
        .mockResolvedValueOnce({ ok: true, result: { refundId: 'ref_99' } })
        .mockResolvedValueOnce({ ok: true, result: { status: 'paid' } });
      registerProviderExecutor('shopify', executor);

      const writeRes = await callToolRequest(app, fixture.workspaceId, {
        agentId: fixture.agentId,
        conversationId: fixture.conversationId,
        integrationKey: 'shopify',
        toolKey: 'shopify__refund_order',
        arguments: { orderId: '1042', amount: 25 },
        idempotencyKey: 'idem-write-before-disable',
      });
      expect(writeRes.status).toBe(200);

      const readRes = await callToolRequest(app, fixture.workspaceId, {
        agentId: fixture.agentId,
        conversationId: fixture.conversationId,
        integrationKey: 'shopify',
        toolKey: 'shopify__get_order',
        arguments: { orderId: '1042' },
        idempotencyKey: 'idem-read-before-disable',
      });
      expect(readRes.status).toBe(200);

      // Owner disables both actions after the initial executions completed.
      await getDb()
        .insert(workspaceActionSettings)
        .values([
          {
            workspaceId: fixture.workspaceId,
            toolKey: 'shopify__refund_order',
            enabled: false,
          },
          {
            workspaceId: fixture.workspaceId,
            toolKey: 'shopify__get_order',
            enabled: false,
          },
        ]);

      // Retrying the completed write must still return the accurate stored receipt.
      const replayWrite = await callToolRequest(app, fixture.workspaceId, {
        agentId: fixture.agentId,
        conversationId: fixture.conversationId,
        integrationKey: 'shopify',
        toolKey: 'shopify__refund_order',
        arguments: { orderId: '1042', amount: 25 },
        idempotencyKey: 'idem-write-before-disable',
      });
      expect(replayWrite.status).toBe(200);
      expect(replayWrite.body).toEqual(writeRes.body);

      // Retrying a completed read would run live, so disabling it blocks the new run.
      const rerunRead = await callToolRequest(app, fixture.workspaceId, {
        agentId: fixture.agentId,
        conversationId: fixture.conversationId,
        integrationKey: 'shopify',
        toolKey: 'shopify__get_order',
        arguments: { orderId: '1042' },
        idempotencyKey: 'idem-read-before-disable',
      });
      expect(rerunRead.status).toBe(422);
      expect(rerunRead.body).toEqual({ error: { code: 'ACTION_UNAVAILABLE' } });
      expect(executor).toHaveBeenCalledTimes(2);
    });
  });
});
