import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '@/app.js';
import { insertWorkspace } from '@/modules/workspaces/workspaces.repository.js';
import { createTestRuntime, seedOwner, seedUser } from '../helpers/test-runtime.js';
import type { TestRuntime } from '../helpers/test-runtime.js';

describe('Workspaces HTTP integration (/api/v1/workspaces)', () => {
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

  it('rejects unauthenticated requests with 401 UNAUTHENTICATED', async () => {
    const app = createApp();

    const res = await request(app).get('/api/v1/workspaces');
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: { code: 'UNAUTHENTICATED' } });
  });

  it('returns an empty list before the user creates any workspaces', async () => {
    const app = createApp();
    const user = await seedUser({ name: 'Hana', email: 'hana@acm.com' });

    const res = await request(app)
      .get('/api/v1/workspaces')
      .set('Authorization', `Bearer ${user.token}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ data: [] });
  });

  it('creates a workspace, trims its name, and includes it in the owner list', async () => {
    const app = createApp();
    const user = await seedUser({ name: 'Hana', email: 'hana@acm.com' });

    const created = await request(app)
      .post('/api/v1/workspaces')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ name: '  Acme Studio  ' });

    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({
      name: 'Acme Studio',
      role: 'owner',
      agentsCount: 0,
    });

    const list = await request(app)
      .get('/api/v1/workspaces')
      .set('Authorization', `Bearer ${user.token}`);

    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0].id).toBe(created.body.data.id);
  });

  it('rejects blank workspace names with 422 VALIDATION_ERROR', async () => {
    const app = createApp();
    const user = await seedUser({ name: 'Hana', email: 'hana@acm.com' });

    const res = await request(app)
      .post('/api/v1/workspaces')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ name: '   ' });

    expect(res.status).toBe(422);
    expect(res.body).toEqual({
      error: {
        code: 'VALIDATION_ERROR',
        details: [{ field: 'name', code: 'too_small' }],
      },
    });
  });

  it('returns workspace detail to the owner and 404 NOT_FOUND to non-owners', async () => {
    const app = createApp();
    const owner = await seedOwner({ name: 'Hana', email: 'hana@acm.com', workspaceName: 'Acme' });
    const other = await seedUser({ name: 'Omar', email: 'omar@acm.com' });

    const ownerDetail = await request(app)
      .get(`/api/v1/workspaces/${owner.workspace.id}`)
      .set('Authorization', `Bearer ${owner.token}`);
    expect(ownerDetail.status).toBe(200);
    expect(ownerDetail.body.data).toMatchObject({
      id: owner.workspace.id,
      name: 'Acme',
      role: 'owner',
      agentsCount: 0,
    });

    const nonOwnerDetail = await request(app)
      .get(`/api/v1/workspaces/${owner.workspace.id}`)
      .set('Authorization', `Bearer ${other.token}`);
    expect(nonOwnerDetail.status).toBe(404);
    expect(nonOwnerDetail.body).toEqual({
      error: { code: 'NOT_FOUND', details: [{ resource: 'workspace' }] },
    });
  });

  it('rejects int4-overflow workspaceId params with 422 VALIDATION_ERROR', async () => {
    const app = createApp();
    const user = await seedUser({ name: 'Hana', email: 'hana@acm.com' });

    const res = await request(app)
      .get('/api/v1/workspaces/999999999999')
      .set('Authorization', `Bearer ${user.token}`);

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details).toEqual([expect.objectContaining({ field: 'workspaceId' })]);
  });

  it('enforces the 10-workspace owner cap with 409 WORKSPACE_LIMIT_REACHED', async () => {
    const app = createApp();
    const user = await seedUser({ name: 'Hana', email: 'hana@acm.com' });

    for (let i = 1; i <= 9; i++) {
      await insertWorkspace({ ownerId: user.user.id, name: `Workspace ${i}` });
    }

    const tenth = await request(app)
      .post('/api/v1/workspaces')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ name: 'Workspace 10' });
    expect(tenth.status).toBe(201);

    const overLimit = await request(app)
      .post('/api/v1/workspaces')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ name: 'Workspace 11' });

    expect(overLimit.status).toBe(409);
    expect(overLimit.body).toEqual({ error: { code: 'WORKSPACE_LIMIT_REACHED' } });
  });
});
