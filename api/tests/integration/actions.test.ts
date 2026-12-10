import { and, eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '@/app.js';
import { getDb } from '@/config/db.js';
import { agents, agentsActions } from '@/database/agents.js';
import { workspaceActionSettings, workspacesIntegrations } from '@/database/integrations.js';
import { ACTION_CATALOG_VERSION, setActionCatalog } from '@/modules/actions/action-catalog.js';
import type { ActionCatalogEntry } from '@/modules/actions/action-catalog.js';
import { markWorkspaceConnectionInvalid } from '@/modules/integrations/provider-registry.js';
import { makeTestActionEntry } from '../helpers/test-action-catalog.js';
import { createTestRuntime, seedOwner } from '../helpers/test-runtime.js';
import type { TestRuntime } from '../helpers/test-runtime.js';

const SAMPLE_CATALOG: readonly ActionCatalogEntry[] = [
  makeTestActionEntry({
    toolKey: 'shopify__get_order',
    integrationKey: 'shopify',
    integrationName: 'Shopify',
    category: 'ecommerce',
    sideEffect: 'read',
    llmDescription: 'LLM-ONLY: Fetch a Shopify order by numeric or GraphQL ID.',
    translations: {
      en: {
        name: 'Retrieve Order',
        shortDescription: 'Look up customer order status and line items.',
      },
      ar: {
        name: 'استرجاع الطلب',
        shortDescription: 'البحث عن حالة طلب العميل وعناصره.',
      },
    },
  }),
  makeTestActionEntry({
    toolKey: 'shopify__refund_order',
    integrationKey: 'shopify',
    integrationName: 'Shopify',
    category: 'ecommerce',
    sideEffect: 'write',
    llmDescription: 'LLM-ONLY: Issue a refund for a paid Shopify order.',
    translations: {
      en: {
        name: 'Refund Order',
        shortDescription: 'Issue a full or partial order refund.',
      },
      ar: {
        name: 'استرداد الطلب',
        shortDescription: 'إصدار استرداد كلي أو جزئي للطلب.',
      },
    },
  }),
  makeTestActionEntry({
    toolKey: 'shopify__legacy_sync',
    integrationKey: 'shopify',
    integrationName: 'Shopify',
    category: 'ecommerce',
    sideEffect: 'write',
    deprecated: true,
    llmDescription: 'LLM-ONLY: Deprecated sync tool.',
  }),
  makeTestActionEntry({
    toolKey: 'crm__search_customer',
    integrationKey: 'crm',
    integrationName: 'CRM Core',
    category: 'crm',
    sideEffect: 'read',
    llmDescription: 'LLM-ONLY: Search CRM customers by email or phone.',
    translations: {
      en: {
        name: 'Search Customer',
        shortDescription: 'Find customer records using account details.',
      },
      ar: {
        name: 'البحث عن عميل',
        shortDescription: 'العثور على سجلات العملاء باستخدام بيانات الحساب.',
      },
    },
  }),
  makeTestActionEntry({
    toolKey: 'slack__post_message',
    integrationKey: 'slack',
    integrationName: 'Slack',
    category: 'messaging',
    sideEffect: 'write',
    llmDescription: 'LLM-ONLY: Send a message to a Slack channel.',
    translations: {
      en: {
        name: 'Post Message',
        shortDescription: 'Send a message to a connected channel.',
      },
      ar: {
        name: 'إرسال رسالة',
        shortDescription: 'إرسال رسالة إلى قناة متصلة.',
      },
    },
  }),
];

describe('Workspace Actions HTTP integration (/api/v1/workspaces/:workspaceId/actions)', () => {
  let runtime: TestRuntime;

  beforeAll(async () => {
    runtime = await createTestRuntime();
  });

  afterAll(async () => {
    await runtime.close();
  });

  beforeEach(async () => {
    await runtime.reset();
    setActionCatalog(SAMPLE_CATALOG);
  });

  async function seedIntegration(input: {
    workspaceId: number;
    integrationKey: string;
    status?: 'connected' | 'invalid';
  }): Promise<void> {
    await getDb()
      .insert(workspacesIntegrations)
      .values({
        workspaceId: input.workspaceId,
        integrationKey: input.integrationKey,
        externalAccountId: `acct-${input.workspaceId}-${input.integrationKey}`,
        encryptedCredentials: 'enc-secret',
        status: input.status ?? 'connected',
      });
  }

  async function seedAgentWithGrant(input: {
    workspaceId: number;
    name: string;
    toolKey: string;
    requiresApproval?: boolean;
  }): Promise<number> {
    const [agent] = await getDb()
      .insert(agents)
      .values({
        workspaceId: input.workspaceId,
        name: input.name,
        instructions: 'Help customers.',
      })
      .returning({ id: agents.id });

    await getDb()
      .insert(agentsActions)
      .values({
        agentId: agent.id,
        toolKey: input.toolKey,
        requiresApproval: input.requiresApproval ?? false,
      });

    return agent.id;
  }

  describe('Auth and owner isolation', () => {
    it('rejects unauthenticated requests with 401 and non-owners with 404 workspace', async () => {
      const app = createApp();
      const owner = await seedOwner({ email: 'owner@example.com' });
      const stranger = await seedOwner({ email: 'stranger@example.com' });
      await seedIntegration({ workspaceId: owner.workspace.id, integrationKey: 'shopify' });

      const base = `/api/v1/workspaces/${owner.workspace.id}/actions`;
      const routes = [
        { method: 'get', path: base },
        { method: 'get', path: `${base}/shopify__get_order` },
        {
          method: 'put',
          path: `${base}/shopify__get_order/availability`,
          body: { enabled: false },
        },
      ] as const;

      for (const route of routes) {
        const unauthReq = request(app)[route.method](route.path);
        const unauthRes = 'body' in route ? await unauthReq.send(route.body) : await unauthReq;
        expect(unauthRes.status, `unauth ${route.method} ${route.path}`).toBe(401);
        expect(unauthRes.body.error.code).toBe('UNAUTHENTICATED');

        const foreignReq = request(app)
          [route.method](route.path)
          .set('Authorization', `Bearer ${stranger.token}`);
        const foreignRes = 'body' in route ? await foreignReq.send(route.body) : await foreignReq;
        expect(foreignRes.status, `non-owner ${route.method} ${route.path}`).toBe(404);
        expect(foreignRes.body).toEqual({
          error: { code: 'NOT_FOUND', details: [{ resource: 'workspace' }] },
        });
      }
    });
  });

  describe('GET /api/v1/workspaces/:workspaceId/actions', () => {
    it('lists non-deprecated actions for connected and invalid integrations only, with unfiltered stats and zero LLM descriptions', async () => {
      const app = createApp();
      const owner = await seedOwner({ email: 'owner@example.com' });
      const otherOwner = await seedOwner({ email: 'other@example.com' });

      await seedIntegration({
        workspaceId: owner.workspace.id,
        integrationKey: 'shopify',
        status: 'connected',
      });
      await seedIntegration({
        workspaceId: owner.workspace.id,
        integrationKey: 'crm',
        status: 'invalid',
      });
      // Disable one healthy action to exercise all three availability states.
      await getDb().insert(workspaceActionSettings).values({
        workspaceId: owner.workspace.id,
        toolKey: 'shopify__refund_order',
        enabled: false,
        updatedBy: owner.user.id,
      });

      await seedAgentWithGrant({
        workspaceId: owner.workspace.id,
        name: 'Support Bot',
        toolKey: 'shopify__get_order',
      });
      await seedAgentWithGrant({
        workspaceId: owner.workspace.id,
        name: 'VIP Bot',
        toolKey: 'shopify__get_order',
      });
      // Agent in another workspace must not inflate assignedAgentsCount.
      await seedAgentWithGrant({
        workspaceId: otherOwner.workspace.id,
        name: 'Foreign Bot',
        toolKey: 'shopify__get_order',
      });

      const res = await request(app)
        .get(`/api/v1/workspaces/${owner.workspace.id}/actions`)
        .set('Authorization', `Bearer ${owner.token}`);

      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        data: {
          catalogVersion: ACTION_CATALOG_VERSION,
          stats: { total: 3, enabled: 1, disabled: 1, unavailable: 1 },
          items: [
            {
              toolKey: 'crm__search_customer',
              integrationKey: 'crm',
              name: 'Search Customer',
              shortDescription: 'Find customer records using account details.',
              integrationName: 'CRM Core',
              category: 'crm',
              sideEffect: 'read',
              availability: 'unavailable',
              assignedAgentsCount: 0,
            },
            {
              toolKey: 'shopify__get_order',
              integrationKey: 'shopify',
              name: 'Retrieve Order',
              shortDescription: 'Look up customer order status and line items.',
              integrationName: 'Shopify',
              category: 'ecommerce',
              sideEffect: 'read',
              availability: 'enabled',
              assignedAgentsCount: 2,
            },
            {
              toolKey: 'shopify__refund_order',
              integrationKey: 'shopify',
              name: 'Refund Order',
              shortDescription: 'Issue a full or partial order refund.',
              integrationName: 'Shopify',
              category: 'ecommerce',
              sideEffect: 'write',
              availability: 'disabled',
              assignedAgentsCount: 0,
            },
          ],
        },
        meta: { page: 1, limit: 20, total: 3, totalPages: 1 },
      });

      // Verify LLM-facing description is never exposed in the response payload.
      expect(JSON.stringify(res.body)).not.toContain('LLM-ONLY');
    });

    it('resolves Arabic display metadata via Accept-Language, falls back unsupported headers to en, and supports localized search and filters', async () => {
      const app = createApp();
      const owner = await seedOwner({ email: 'owner@example.com' });
      await seedIntegration({ workspaceId: owner.workspace.id, integrationKey: 'shopify' });
      await seedIntegration({ workspaceId: owner.workspace.id, integrationKey: 'crm' });

      const arRes = await request(app)
        .get(`/api/v1/workspaces/${owner.workspace.id}/actions`)
        .set('Authorization', `Bearer ${owner.token}`)
        .set('Accept-Language', 'ar-EG,en;q=0.5');

      expect(arRes.status).toBe(200);
      expect(arRes.body.data.items).toEqual([
        expect.objectContaining({
          toolKey: 'crm__search_customer',
          name: 'البحث عن عميل',
          integrationName: 'CRM Core',
          category: 'crm',
        }),
        expect.objectContaining({
          toolKey: 'shopify__get_order',
          name: 'استرجاع الطلب',
          integrationName: 'Shopify',
          category: 'ecommerce',
        }),
        expect.objectContaining({
          toolKey: 'shopify__refund_order',
          name: 'استرداد الطلب',
          integrationName: 'Shopify',
          category: 'ecommerce',
        }),
      ]);

      // Unsupported locale header falls back to English.
      const frRes = await request(app)
        .get(`/api/v1/workspaces/${owner.workspace.id}/actions`)
        .set('Authorization', `Bearer ${owner.token}`)
        .set('Accept-Language', 'fr-FR');
      expect(frRes.status).toBe(200);
      expect(frRes.body.data.items[1]).toMatchObject({
        toolKey: 'shopify__get_order',
        name: 'Retrieve Order',
        integrationName: 'Shopify',
      });

      // Search in Arabic keeps unfiltered workspace stats intact.
      const searchRes = await request(app)
        .get(`/api/v1/workspaces/${owner.workspace.id}/actions`)
        .query({ search: 'استرجاع', integration_key: '', availability: '', side_effect: '' })
        .set('Authorization', `Bearer ${owner.token}`)
        .set('Accept-Language', 'ar');

      expect(searchRes.status).toBe(200);
      expect(searchRes.body.data.stats).toEqual({
        total: 3,
        enabled: 3,
        disabled: 0,
        unavailable: 0,
      });
      expect(searchRes.body.data.items.map((item: { toolKey: string }) => item.toolKey)).toEqual([
        'shopify__get_order',
      ]);
      expect(searchRes.body.meta).toEqual({ page: 1, limit: 20, total: 1, totalPages: 1 });

      // Filter by category and side_effect.
      const filterRes = await request(app)
        .get(`/api/v1/workspaces/${owner.workspace.id}/actions`)
        .query({ category: 'ecommerce', side_effect: 'write' })
        .set('Authorization', `Bearer ${owner.token}`);

      expect(filterRes.status).toBe(200);
      expect(filterRes.body.data.items.map((item: { toolKey: string }) => item.toolKey)).toEqual([
        'shopify__refund_order',
      ]);

      // Filter by stable category enum under Arabic locale, plus integration_key and availability.
      await getDb().insert(workspaceActionSettings).values({
        workspaceId: owner.workspace.id,
        toolKey: 'shopify__refund_order',
        enabled: false,
      });

      const arCategoryRes = await request(app)
        .get(`/api/v1/workspaces/${owner.workspace.id}/actions`)
        .query({ category: 'crm' })
        .set('Authorization', `Bearer ${owner.token}`)
        .set('Accept-Language', 'ar');
      expect(arCategoryRes.status).toBe(200);
      expect(
        arCategoryRes.body.data.items.map((item: { toolKey: string }) => item.toolKey),
      ).toEqual(['crm__search_customer']);

      const integrationAndAvailabilityRes = await request(app)
        .get(`/api/v1/workspaces/${owner.workspace.id}/actions`)
        .query({ integration_key: 'shopify', availability: 'disabled' })
        .set('Authorization', `Bearer ${owner.token}`);
      expect(integrationAndAvailabilityRes.status).toBe(200);
      expect(
        integrationAndAvailabilityRes.body.data.items.map(
          (item: { toolKey: string }) => item.toolKey,
        ),
      ).toEqual(['shopify__refund_order']);

      // Invalid enum filters return 422 VALIDATION_ERROR with invalid_value.
      const badFilterRes = await request(app)
        .get(`/api/v1/workspaces/${owner.workspace.id}/actions`)
        .query({ availability: 'bogus', category: 'bogus' })
        .set('Authorization', `Bearer ${owner.token}`);
      expect(badFilterRes.status).toBe(422);
      expect(badFilterRes.body.error.code).toBe('VALIDATION_ERROR');
      expect(badFilterRes.body.error.details).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ field: 'availability', code: 'invalid_value' }),
          expect.objectContaining({ field: 'category', code: 'invalid_value' }),
        ]),
      );
    });

    it('paginates deterministically and returns totalPages 0 when empty', async () => {
      const app = createApp();
      const owner = await seedOwner({ email: 'owner@example.com' });

      const emptyRes = await request(app)
        .get(`/api/v1/workspaces/${owner.workspace.id}/actions`)
        .set('Authorization', `Bearer ${owner.token}`);

      expect(emptyRes.status).toBe(200);
      expect(emptyRes.body.data.stats).toEqual({
        total: 0,
        enabled: 0,
        disabled: 0,
        unavailable: 0,
      });
      expect(emptyRes.body.data.items).toEqual([]);
      expect(emptyRes.body.meta).toEqual({ page: 1, limit: 20, total: 0, totalPages: 0 });

      await seedIntegration({ workspaceId: owner.workspace.id, integrationKey: 'shopify' });
      await seedIntegration({ workspaceId: owner.workspace.id, integrationKey: 'crm' });

      const page2 = await request(app)
        .get(`/api/v1/workspaces/${owner.workspace.id}/actions?page=2&limit=2`)
        .set('Authorization', `Bearer ${owner.token}`);

      expect(page2.status).toBe(200);
      expect(page2.body.data.items.map((item: { toolKey: string }) => item.toolKey)).toEqual([
        'shopify__refund_order',
      ]);
      expect(page2.body.meta).toEqual({ page: 2, limit: 2, total: 3, totalPages: 2 });
    });
  });

  describe('GET /api/v1/workspaces/:workspaceId/actions/:toolKey', () => {
    it('returns action detail with sorted assignedAgents and reflects invalid connection via provider-registry', async () => {
      const app = createApp();
      const owner = await seedOwner({ email: 'owner@example.com' });
      await seedIntegration({ workspaceId: owner.workspace.id, integrationKey: 'shopify' });

      const zoeId = await seedAgentWithGrant({
        workspaceId: owner.workspace.id,
        name: 'Zoe Bot',
        toolKey: 'shopify__get_order',
        requiresApproval: true,
      });
      const alphaId = await seedAgentWithGrant({
        workspaceId: owner.workspace.id,
        name: 'Alpha Bot',
        toolKey: 'shopify__get_order',
        requiresApproval: false,
      });

      const res = await request(app)
        .get(`/api/v1/workspaces/${owner.workspace.id}/actions/shopify__get_order`)
        .set('Authorization', `Bearer ${owner.token}`);

      expect(res.status).toBe(200);
      expect(res.body.data).toEqual({
        toolKey: 'shopify__get_order',
        integrationKey: 'shopify',
        name: 'Retrieve Order',
        shortDescription: 'Look up customer order status and line items.',
        integrationName: 'Shopify',
        category: 'ecommerce',
        sideEffect: 'read',
        availability: 'enabled',
        enabled: true,
        catalogVersion: ACTION_CATALOG_VERSION,
        assignedAgents: [
          { id: alphaId, name: 'Alpha Bot', requiresApproval: false },
          { id: zoeId, name: 'Zoe Bot', requiresApproval: true },
        ],
      });

      // Mark connection invalid via Spec 1A seam -> availability becomes unavailable while enabled stays true.
      const marked = await markWorkspaceConnectionInvalid({
        workspaceId: owner.workspace.id,
        integrationKey: 'shopify',
      });
      expect(marked).toBe(true);

      const invalidRes = await request(app)
        .get(`/api/v1/workspaces/${owner.workspace.id}/actions/shopify__get_order`)
        .set('Authorization', `Bearer ${owner.token}`);

      expect(invalidRes.status).toBe(200);
      expect(invalidRes.body.data.availability).toBe('unavailable');
      expect(invalidRes.body.data.enabled).toBe(true);
    });

    it('returns 404 action for unknown, deprecated, or never-connected actions', async () => {
      const app = createApp();
      const owner = await seedOwner({ email: 'owner@example.com' });
      await seedIntegration({ workspaceId: owner.workspace.id, integrationKey: 'shopify' });

      for (const toolKey of ['unknown__tool', 'shopify__legacy_sync', 'slack__post_message']) {
        const res = await request(app)
          .get(`/api/v1/workspaces/${owner.workspace.id}/actions/${toolKey}`)
          .set('Authorization', `Bearer ${owner.token}`);

        expect(res.status, `toolKey=${toolKey}`).toBe(404);
        expect(res.body).toEqual({
          error: { code: 'NOT_FOUND', details: [{ resource: 'action' }] },
        });
      }
    });
  });

  describe('PUT /api/v1/workspaces/:workspaceId/actions/:toolKey/availability', () => {
    it('disables via sparse override while preserving agent grants, and deletes the override row on re-enable', async () => {
      const app = createApp();
      const owner = await seedOwner({ email: 'owner@example.com' });
      await seedIntegration({ workspaceId: owner.workspace.id, integrationKey: 'shopify' });
      const agentId = await seedAgentWithGrant({
        workspaceId: owner.workspace.id,
        name: 'Support Bot',
        toolKey: 'shopify__get_order',
        requiresApproval: true,
      });

      const disableRes = await request(app)
        .put(`/api/v1/workspaces/${owner.workspace.id}/actions/shopify__get_order/availability`)
        .set('Authorization', `Bearer ${owner.token}`)
        .send({ enabled: false });

      expect(disableRes.status).toBe(200);
      expect(disableRes.body.data).toEqual({
        toolKey: 'shopify__get_order',
        integrationKey: 'shopify',
        name: 'Retrieve Order',
        shortDescription: 'Look up customer order status and line items.',
        integrationName: 'Shopify',
        category: 'ecommerce',
        sideEffect: 'read',
        availability: 'disabled',
        enabled: false,
      });

      const disabledRows = await getDb()
        .select()
        .from(workspaceActionSettings)
        .where(
          and(
            eq(workspaceActionSettings.workspaceId, owner.workspace.id),
            eq(workspaceActionSettings.toolKey, 'shopify__get_order'),
          ),
        );
      expect(disabledRows).toHaveLength(1);
      expect(disabledRows[0]?.enabled).toBe(false);
      expect(disabledRows[0]?.updatedBy).toBe(owner.user.id);

      // Idempotent second disable exercises the upsert conflict-update path cleanly.
      const secondDisableRes = await request(app)
        .put(`/api/v1/workspaces/${owner.workspace.id}/actions/shopify__get_order/availability`)
        .set('Authorization', `Bearer ${owner.token}`)
        .send({ enabled: false });
      expect(secondDisableRes.status).toBe(200);
      expect(secondDisableRes.body.data.availability).toBe('disabled');
      expect(secondDisableRes.body.data.enabled).toBe(false);

      // Existing agent grant and approval flag must remain intact.
      const grants = await getDb()
        .select()
        .from(agentsActions)
        .where(eq(agentsActions.agentId, agentId));
      expect(grants).toHaveLength(1);
      expect(grants[0]?.requiresApproval).toBe(true);

      // Re-enabling removes the sparse override row.
      const enableRes = await request(app)
        .put(`/api/v1/workspaces/${owner.workspace.id}/actions/shopify__get_order/availability`)
        .set('Authorization', `Bearer ${owner.token}`)
        .send({ enabled: true });

      expect(enableRes.status).toBe(200);
      expect(enableRes.body.data.availability).toBe('enabled');
      expect(enableRes.body.data.enabled).toBe(true);

      const remainingRows = await getDb()
        .select()
        .from(workspaceActionSettings)
        .where(
          and(
            eq(workspaceActionSettings.workspaceId, owner.workspace.id),
            eq(workspaceActionSettings.toolKey, 'shopify__get_order'),
          ),
        );
      expect(remainingRows).toHaveLength(0);
    });

    it('rejects both enable and disable on an invalid connection with 409 ACTION_UNAVAILABLE', async () => {
      const app = createApp();
      const owner = await seedOwner({ email: 'owner@example.com' });
      await seedIntegration({
        workspaceId: owner.workspace.id,
        integrationKey: 'crm',
        status: 'invalid',
      });

      for (const enabled of [true, false]) {
        const res = await request(app)
          .put(`/api/v1/workspaces/${owner.workspace.id}/actions/crm__search_customer/availability`)
          .set('Authorization', `Bearer ${owner.token}`)
          .send({ enabled });

        expect(res.status, `enabled=${enabled}`).toBe(409);
        expect(res.body).toEqual({ error: { code: 'ACTION_UNAVAILABLE' } });
      }
    });

    it('returns 404 for unconnected actions and 422 VALIDATION_ERROR for invalid body', async () => {
      const app = createApp();
      const owner = await seedOwner({ email: 'owner@example.com' });
      await seedIntegration({ workspaceId: owner.workspace.id, integrationKey: 'shopify' });

      const unconnectedRes = await request(app)
        .put(`/api/v1/workspaces/${owner.workspace.id}/actions/slack__post_message/availability`)
        .set('Authorization', `Bearer ${owner.token}`)
        .send({ enabled: false });
      expect(unconnectedRes.status).toBe(404);
      expect(unconnectedRes.body).toEqual({
        error: { code: 'NOT_FOUND', details: [{ resource: 'action' }] },
      });

      const badBodyRes = await request(app)
        .put(`/api/v1/workspaces/${owner.workspace.id}/actions/shopify__get_order/availability`)
        .set('Authorization', `Bearer ${owner.token}`)
        .send({ enabled: 'yes' });
      expect(badBodyRes.status).toBe(422);
      expect(badBodyRes.body.error.code).toBe('VALIDATION_ERROR');
      expect(badBodyRes.body.error.details).toEqual([
        expect.objectContaining({ field: 'enabled', code: 'invalid_type' }),
      ]);
    });
  });
});
