import { getDb } from '../../config/db.js';
import type { DbExecutor } from '../../config/db.js';
import { processedWebhookEvents } from '../../database/webhooks.js';

export interface ClaimWebhookEventInput {
  eventId: string;
  eventType: string;
}

export async function claimWebhookEvent(
  input: ClaimWebhookEventInput,
  tx: DbExecutor = getDb(),
): Promise<boolean> {
  const inserted = await tx
    .insert(processedWebhookEvents)
    .values({
      eventId: input.eventId,
      eventType: input.eventType,
    })
    .onConflictDoNothing({ target: processedWebhookEvents.eventId })
    .returning({ eventId: processedWebhookEvents.eventId });

  return inserted.length > 0;
}
