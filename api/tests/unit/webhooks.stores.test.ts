import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearWebhookStores,
  DEDUP_TTL_MS,
  hasProcessedWebhookEvent,
  markWebhookEventProcessed,
  MAX_DEDUP_ENTRIES,
} from '@/modules/webhooks/webhooks.stores.js';

describe('webhooks deduplication store', () => {
  beforeEach(() => {
    clearWebhookStores();
  });

  it('tracks processed event IDs until TTL expiry', () => {
    const startMs = 1_000_000;

    expect(hasProcessedWebhookEvent({ eventId: 'evt-1', nowMs: startMs })).toBe(false);

    markWebhookEventProcessed({ eventId: 'evt-1', nowMs: startMs });
    expect(hasProcessedWebhookEvent({ eventId: 'evt-1', nowMs: startMs + DEDUP_TTL_MS - 1 })).toBe(
      true,
    );
    expect(hasProcessedWebhookEvent({ eventId: 'evt-1', nowMs: startMs + DEDUP_TTL_MS })).toBe(
      false,
    );
  });

  it('prunes expired entries before evicting oldest live entries at capacity', () => {
    const startMs = 1_000_000;

    for (let i = 0; i < MAX_DEDUP_ENTRIES; i++) {
      markWebhookEventProcessed({ eventId: `evt-${i}`, nowMs: startMs });
    }

    // Adding one more while all entries are live evicts the oldest entry (evt-0).
    markWebhookEventProcessed({ eventId: 'evt-overflow', nowMs: startMs + 1 });
    expect(hasProcessedWebhookEvent({ eventId: 'evt-0', nowMs: startMs + 1 })).toBe(false);
    expect(hasProcessedWebhookEvent({ eventId: 'evt-1', nowMs: startMs + 1 })).toBe(true);
    expect(hasProcessedWebhookEvent({ eventId: 'evt-overflow', nowMs: startMs + 1 })).toBe(true);

    // After TTL elapses, adding a fresh entry prunes all expired entries cleanly.
    const afterExpiry = startMs + DEDUP_TTL_MS + 2;
    markWebhookEventProcessed({ eventId: 'evt-fresh', nowMs: afterExpiry });
    expect(hasProcessedWebhookEvent({ eventId: 'evt-1', nowMs: afterExpiry })).toBe(false);
    expect(hasProcessedWebhookEvent({ eventId: 'evt-fresh', nowMs: afterExpiry })).toBe(true);
  });
});
