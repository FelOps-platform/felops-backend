import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { getDb } from '@/config/db.js';
import { agents, agentsActions, workspacesChannels } from '@/database/agents.js';
import { conversations, executions } from '@/database/conversations.js';
import { workspacesIntegrations } from '@/database/integrations.js';
import { setActionCatalog } from '@/modules/actions/action-catalog.js';
import { registerProviderExecutor } from '@/modules/integrations/provider-registry.js';
import type { ProviderToolExecutor } from '@/modules/integrations/provider-registry.js';
import {
  TOOL_EXECUTION_RETRY_DELAYS_MS,
  TOOL_EXECUTION_TIMEOUT_MS,
} from '@/modules/internal/internal.constants.js';
import { callInternalTool } from '@/modules/internal/internal-tool-call.service.js';
import { makeTestActionEntry } from '../helpers/test-action-catalog.js';
import { createTestRuntime, seedOwner } from '../helpers/test-runtime.js';
import type { TestRuntime } from '../helpers/test-runtime.js';

describe('internal-tool-call.service retries and timeout', () => {
  let runtime: TestRuntime;

  beforeAll(async () => {
    runtime = await createTestRuntime();
  });

  afterAll(async () => {
    await runtime.close();
  });

  beforeEach(async () => {
    await runtime.reset();
    setActionCatalog([
      makeTestActionEntry({
        toolKey: 'shopify__get_order',
        integrationKey: 'shopify',
        sideEffect: 'read',
        inputSchema: z.strictObject({ orderId: z.string().min(1) }),
      }),
    ]);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function seedReadyFixture() {
    const owner = await seedOwner({ email: 'timer-owner@example.com' });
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

    await getDb().insert(workspacesIntegrations).values({
      workspaceId: owner.workspace.id,
      integrationKey: 'shopify',
      externalAccountId: 'acct-shopify',
      encryptedCredentials: 'enc-secret',
      status: 'connected',
    });

    await getDb().insert(agentsActions).values({
      agentId: agent.id,
      toolKey: 'shopify__get_order',
      requiresApproval: false,
    });

    return {
      workspaceId: owner.workspace.id,
      agentId: agent.id,
      conversationId: conversation.id,
    };
  }

  it('retries transient failures on exact 200ms/400ms backoff (3 total attempts) and persists retryable failure', async () => {
    const fixture = await seedReadyFixture();
    let resolveFirstAttempt!: () => void;
    const firstAttemptStarted = new Promise<void>((resolve) => {
      resolveFirstAttempt = resolve;
    });

    const executor = vi.fn<ProviderToolExecutor>(async () => {
      resolveFirstAttempt();
      return {
        ok: false,
        kind: 'transient',
        code: 'PROVIDER_503',
        message: 'Upstream temporarily unavailable',
      };
    });
    registerProviderExecutor('shopify', executor);

    vi.useFakeTimers();

    const callPromise = callInternalTool({
      workspaceId: fixture.workspaceId,
      agentId: fixture.agentId,
      conversationId: fixture.conversationId,
      integrationKey: 'shopify',
      toolKey: 'shopify__get_order',
      arguments: { orderId: '1042' },
      idempotencyKey: 'idem-backoff-schedule',
    });

    await firstAttemptStarted;
    expect(executor).toHaveBeenCalledTimes(1);

    const [delay1, delay2] = TOOL_EXECUTION_RETRY_DELAYS_MS;

    await vi.advanceTimersByTimeAsync(delay1 - 1);
    expect(executor).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(executor).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(delay2 - 1);
    expect(executor).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(executor).toHaveBeenCalledTimes(3);

    const result = await callPromise;
    expect(result).toEqual({
      id: expect.any(Number),
      status: 'failed',
      error: {
        code: 'PROVIDER_503',
        message: 'Upstream temporarily unavailable',
        retryable: true,
      },
    });

    const [row] = await getDb().select().from(executions).where(eq(executions.id, result.id));
    expect(row).toMatchObject({
      status: 'failed',
      errorCode: 'PROVIDER_503',
      errorMessage: 'Upstream temporarily unavailable',
      retryable: true,
    });
    expect(row?.finishedAt).toBeInstanceOf(Date);
  });

  it('aborts a stalled provider execution at the 20s total timeout and finalizes row as PROVIDER_TIMEOUT', async () => {
    const fixture = await seedReadyFixture();
    let capturedSignal: AbortSignal | undefined;
    let resolveStarted!: () => void;
    const providerStarted = new Promise<void>((resolve) => {
      resolveStarted = resolve;
    });

    const executor = vi.fn<ProviderToolExecutor>((req) => {
      capturedSignal = req.signal;
      resolveStarted();
      return new Promise(() => {});
    });
    registerProviderExecutor('shopify', executor);

    vi.useFakeTimers();

    // Bridge native AbortSignal.timeout to fake setTimeout so the 20s budget runs deterministically.
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const controller = new AbortController();
      setTimeout(
        () =>
          controller.abort(
            new DOMException('The operation was aborted due to timeout', 'TimeoutError'),
          ),
        ms,
      );
      return controller.signal;
    });

    const callPromise = callInternalTool({
      workspaceId: fixture.workspaceId,
      agentId: fixture.agentId,
      conversationId: fixture.conversationId,
      integrationKey: 'shopify',
      toolKey: 'shopify__get_order',
      arguments: { orderId: '1042' },
      idempotencyKey: 'idem-timeout-stalled',
    });

    await providerStarted;
    expect(timeoutSpy).toHaveBeenCalledWith(TOOL_EXECUTION_TIMEOUT_MS);
    expect(capturedSignal).toBeInstanceOf(AbortSignal);
    expect(capturedSignal?.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(TOOL_EXECUTION_TIMEOUT_MS - 1);
    expect(capturedSignal?.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(capturedSignal?.aborted).toBe(true);

    const result = await callPromise;
    expect(result).toEqual({
      id: expect.any(Number),
      status: 'failed',
      error: {
        code: 'PROVIDER_TIMEOUT',
        message: 'Tool execution timed out',
        retryable: true,
      },
    });

    const [row] = await getDb().select().from(executions).where(eq(executions.id, result.id));
    expect(row).toMatchObject({
      status: 'failed',
      errorCode: 'PROVIDER_TIMEOUT',
      errorMessage: 'Tool execution timed out',
      retryable: true,
    });
    expect(row?.finishedAt).toBeInstanceOf(Date);
  });
});
