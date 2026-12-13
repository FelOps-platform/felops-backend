import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/config/db.js';
import { agentsActions } from '@/database/agents.js';
import { workspaceActionSettings, workspacesIntegrations } from '@/database/integrations.js';
import { agentsKnowledgeSources, knowledgeSources } from '@/database/knowledge.js';
import { ACTION_CATALOG_VERSION, setActionCatalog } from '@/modules/actions/action-catalog.js';
import { DEFAULT_AGENT_CONFIG_INSTRUCTIONS } from '@/modules/agents/agents.constants.js';
import { insertAgent } from '@/modules/agents/agents.repository.js';
import { buildAgentConfig } from '@/modules/agents/services/agent-config.service.js';
import { makeTestActionEntry } from '../helpers/test-action-catalog.js';
import { createTestRuntime, seedOwner } from '../helpers/test-runtime.js';
import type { TestRuntime } from '../helpers/test-runtime.js';

describe('buildAgentConfig integration', () => {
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

  async function seedIntegration(input: {
    workspaceId: number;
    integrationKey: string;
    status: 'connected' | 'invalid';
  }) {
    await getDb()
      .insert(workspacesIntegrations)
      .values({
        workspaceId: input.workspaceId,
        integrationKey: input.integrationKey,
        externalAccountId: `ext-${input.integrationKey}`,
        encryptedCredentials: 'enc',
        status: input.status,
      });
  }

  async function seedKnowledgeSource(input: {
    workspaceId: number;
    name: string;
    status: 'ready' | 'processing' | 'failed';
  }) {
    hashCounter += 1;
    const [row] = await getDb()
      .insert(knowledgeSources)
      .values({
        workspaceId: input.workspaceId,
        sourceType: 'url',
        contentHash: String(hashCounter).padStart(64, '0'),
        name: input.name,
        url: `https://example.test/source-${hashCounter}`,
        status: input.status,
      })
      .returning();
    return row;
  }

  it('builds agent_config with enabled non-deprecated tools, ready knowledge sources, and instruction defaults', async () => {
    const owner = await seedOwner({ email: 'owner@example.com' });
    setActionCatalog([
      makeTestActionEntry({ toolKey: 'shopify__get_order', integrationKey: 'shopify' }),
      makeTestActionEntry({
        toolKey: 'shopify__refund_order',
        integrationKey: 'shopify',
        sideEffect: 'write',
      }),
      makeTestActionEntry({
        toolKey: 'shopify__cancel_order',
        integrationKey: 'shopify',
        sideEffect: 'write',
      }),
      makeTestActionEntry({
        toolKey: 'shopify__legacy_sync',
        integrationKey: 'shopify',
        deprecated: true,
      }),
      makeTestActionEntry({ toolKey: 'slack__post_message', integrationKey: 'slack' }),
      makeTestActionEntry({ toolKey: 'zendesk__create_ticket', integrationKey: 'zendesk' }),
    ]);

    await seedIntegration({
      workspaceId: owner.workspace.id,
      integrationKey: 'shopify',
      status: 'connected',
    });
    await seedIntegration({
      workspaceId: owner.workspace.id,
      integrationKey: 'slack',
      status: 'invalid',
    });
    // zendesk is intentionally unconnected.

    await getDb().insert(workspaceActionSettings).values({
      workspaceId: owner.workspace.id,
      toolKey: 'shopify__cancel_order',
      enabled: false,
    });

    const agent = await insertAgent({
      workspaceId: owner.workspace.id,
      name: 'Customer Experience',
      instructions: 'Help customers resolve order questions.',
    });

    await getDb()
      .insert(agentsActions)
      .values([
        { agentId: agent.id, toolKey: 'shopify__get_order', requiresApproval: false },
        { agentId: agent.id, toolKey: 'shopify__refund_order', requiresApproval: true },
        { agentId: agent.id, toolKey: 'shopify__cancel_order', requiresApproval: true },
        { agentId: agent.id, toolKey: 'shopify__legacy_sync', requiresApproval: false },
        { agentId: agent.id, toolKey: 'slack__post_message', requiresApproval: false },
        { agentId: agent.id, toolKey: 'zendesk__create_ticket', requiresApproval: false },
        { agentId: agent.id, toolKey: 'removed__old_tool', requiresApproval: true },
      ]);

    const readyFirst = await seedKnowledgeSource({
      workspaceId: owner.workspace.id,
      name: 'Refund Policy',
      status: 'ready',
    });
    const processingSource = await seedKnowledgeSource({
      workspaceId: owner.workspace.id,
      name: 'Pending FAQ',
      status: 'processing',
    });
    const failedSource = await seedKnowledgeSource({
      workspaceId: owner.workspace.id,
      name: 'Broken Doc',
      status: 'failed',
    });
    const readySecond = await seedKnowledgeSource({
      workspaceId: owner.workspace.id,
      name: 'Shipping Guide',
      status: 'ready',
    });
    // Unassigned ready source should not appear.
    await seedKnowledgeSource({
      workspaceId: owner.workspace.id,
      name: 'Internal Notes',
      status: 'ready',
    });

    await getDb()
      .insert(agentsKnowledgeSources)
      .values([
        { agentId: agent.id, sourceId: readySecond.id },
        { agentId: agent.id, sourceId: processingSource.id },
        { agentId: agent.id, sourceId: failedSource.id },
        { agentId: agent.id, sourceId: readyFirst.id },
      ]);

    const config = await buildAgentConfig({
      workspaceId: owner.workspace.id,
      agentId: agent.id,
    });

    expect(config).toEqual({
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
      knowledge_source_ids: [readyFirst.id, readySecond.id],
    });
  });

  it('throws 404 NOT_FOUND when agent does not exist or belongs to another workspace', async () => {
    const ownerA = await seedOwner({ email: 'owner-a@example.com', workspaceName: 'Workspace A' });
    const ownerB = await seedOwner({ email: 'owner-b@example.com', workspaceName: 'Workspace B' });
    const agentInB = await insertAgent({
      workspaceId: ownerB.workspace.id,
      name: 'Other Agent',
      instructions: 'Other workspace instructions.',
    });

    await expect(
      buildAgentConfig({ workspaceId: ownerA.workspace.id, agentId: 999_999 }),
      'missing agent',
    ).rejects.toMatchObject({
      statusCode: 404,
      code: 'NOT_FOUND',
      details: [{ resource: 'agent' }],
    });

    await expect(
      buildAgentConfig({ workspaceId: ownerA.workspace.id, agentId: agentInB.id }),
      'cross-workspace agent',
    ).rejects.toMatchObject({
      statusCode: 404,
      code: 'NOT_FOUND',
      details: [{ resource: 'agent' }],
    });
  });
});
