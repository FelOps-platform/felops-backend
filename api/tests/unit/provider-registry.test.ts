import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  executeProviderTool,
  registerProviderExecutor,
  resetProviderExecutors,
} from '@/modules/integrations/provider-registry.js';

describe('provider-registry tool executor seam', () => {
  afterEach(() => {
    resetProviderExecutors();
  });

  it('returns PROVIDER_NOT_IMPLEMENTED when no executor is registered for the integration', async () => {
    const outcome = await executeProviderTool({
      workspaceId: 1,
      integrationKey: 'shopify',
      toolKey: 'shopify__get_order',
      arguments: { orderId: 'ord_1' },
    });

    expect(outcome).toEqual({
      ok: false,
      kind: 'terminal',
      code: 'PROVIDER_NOT_IMPLEMENTED',
      message: 'No provider executor registered for integration "shopify".',
    });
  });

  it('delegates execution to the registered provider executor and clears on reset', async () => {
    const executor = vi.fn().mockResolvedValue({
      ok: true,
      result: { orderId: 'ord_1', status: 'paid' },
    });
    registerProviderExecutor('shopify', executor);

    const request = {
      workspaceId: 7,
      integrationKey: 'shopify',
      toolKey: 'shopify__get_order',
      arguments: { orderId: 'ord_1' },
    };
    const outcome = await executeProviderTool(request);

    expect(executor).toHaveBeenCalledWith(request);
    expect(outcome).toEqual({ ok: true, result: { orderId: 'ord_1', status: 'paid' } });

    resetProviderExecutors();
    const afterReset = await executeProviderTool(request);
    expect(afterReset).toMatchObject({
      ok: false,
      kind: 'terminal',
      code: 'PROVIDER_NOT_IMPLEMENTED',
    });
  });
});
