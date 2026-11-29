import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createUser } from '@/modules/auth/auth.repository.js';
import { assertOwnedWorkspace, createWorkspace } from '@/modules/workspaces/workspaces.service.js';
import { createTestRuntime } from '../helpers/test-runtime.js';
import type { TestRuntime } from '../helpers/test-runtime.js';

describe('workspaces.service assertOwnedWorkspace', () => {
  let runtime: TestRuntime;

  beforeAll(async () => {
    runtime = await createTestRuntime();
  });

  beforeEach(async () => {
    await runtime.reset();
  });

  afterAll(async () => {
    await runtime.close();
  });

  it('allows workspace owners and rejects non-owners or missing workspaces with 404 NOT_FOUND', async () => {
    const owner = await createUser({
      name: 'Owner',
      email: 'owner@acme.test',
      passwordHash: 'hash',
    });
    const otherUser = await createUser({
      name: 'Other',
      email: 'other@acme.test',
      passwordHash: 'hash',
    });
    const workspace = await createWorkspace({ userId: owner.id, name: 'Acme Studio' });

    await expect(
      assertOwnedWorkspace({ userId: owner.id, workspaceId: workspace.id }),
    ).resolves.toBeUndefined();

    await expect(
      assertOwnedWorkspace({ userId: otherUser.id, workspaceId: workspace.id }),
    ).rejects.toMatchObject({
      statusCode: 404,
      code: 'NOT_FOUND',
      details: [{ resource: 'workspace' }],
    });

    await expect(
      assertOwnedWorkspace({ userId: owner.id, workspaceId: 999_999 }),
    ).rejects.toMatchObject({
      statusCode: 404,
      code: 'NOT_FOUND',
      details: [{ resource: 'workspace' }],
    });
  });
});
