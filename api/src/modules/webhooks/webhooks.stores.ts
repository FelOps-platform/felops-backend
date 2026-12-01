// Best-effort in-memory dedup for idempotent state updates (e.g. ingestion.status) only.
// Side-effecting webhook handlers (message.final, approval.required) must use transactional DB idempotency.
export const MAX_DEDUP_ENTRIES = 10_000;
export const DEDUP_TTL_MS = 24 * 60 * 60 * 1000;

const processedEvents = new Map<string, number>();

export function hasProcessedWebhookEvent(input: { eventId: string; nowMs?: number }): boolean {
  const nowMs = input.nowMs ?? Date.now();
  const expiresAt = processedEvents.get(input.eventId);
  if (expiresAt === undefined) {
    return false;
  }
  if (expiresAt <= nowMs) {
    processedEvents.delete(input.eventId);
    return false;
  }
  return true;
}

export function markWebhookEventProcessed(input: { eventId: string; nowMs?: number }): void {
  const nowMs = input.nowMs ?? Date.now();
  if (processedEvents.size >= MAX_DEDUP_ENTRIES) {
    pruneExpired(nowMs);
    evictOldestIfFull(input.eventId);
  }
  processedEvents.delete(input.eventId);
  processedEvents.set(input.eventId, nowMs + DEDUP_TTL_MS);
}

export function clearWebhookStores(): void {
  processedEvents.clear();
}

function pruneExpired(nowMs: number): void {
  for (const [eventId, expiresAt] of processedEvents) {
    if (expiresAt <= nowMs) {
      processedEvents.delete(eventId);
    }
  }
}

function evictOldestIfFull(incomingEventId: string): void {
  if (processedEvents.size >= MAX_DEDUP_ENTRIES && !processedEvents.has(incomingEventId)) {
    const oldestKey = processedEvents.keys().next().value;
    if (oldestKey !== undefined) {
      processedEvents.delete(oldestKey);
    }
  }
}
