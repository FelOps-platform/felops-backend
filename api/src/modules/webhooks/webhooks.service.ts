import { getDb } from '../../config/db.js';
import { getLogger } from '../../config/logger.js';
import { applyIngestionStatusUpdate } from '../knowledge/knowledge.service.js';
import { claimWebhookEvent } from './webhooks.repository.js';
import type { AiWebhookEvent } from './webhooks.schemas.js';

export async function handleAiWebhookEvent(event: AiWebhookEvent): Promise<void> {
  const eventType = event.type === 'unknown' ? event.rawType : event.type;

  // Claim event_id and apply DB updates in one transaction so retries are safe across restarts and replicas.
  const isUnknownEvent = await getDb().transaction(async (tx) => {
    const isFirstDelivery = await claimWebhookEvent({ eventId: event.event_id, eventType }, tx);
    if (!isFirstDelivery) {
      return false;
    }

    switch (event.type) {
      case 'ingestion.status':
        await applyIngestionStatusUpdate(
          {
            workspaceId: event.workspace_id,
            sourceId: event.data.source_id,
            status: event.data.status,
            error: event.data.error,
          },
          tx,
        );
        return false;
      case 'unknown':
        return true;
    }
  });

  if (isUnknownEvent) {
    getLogger().warn(
      { eventId: event.event_id, type: eventType, workspaceId: event.workspace_id },
      'Ignoring unknown AI webhook event type',
    );
  }
}
