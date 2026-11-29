import { getLogger } from '../../config/logger.js';
import { applyIngestionStatusUpdate } from '../knowledge/knowledge.service.js';
import type { AiWebhookEvent } from './webhooks.schemas.js';
import { hasProcessedWebhookEvent, markWebhookEventProcessed } from './webhooks.stores.js';

export async function handleAiWebhookEvent(event: AiWebhookEvent): Promise<void> {
  if (hasProcessedWebhookEvent({ eventId: event.event_id })) {
    return;
  }

  switch (event.kind) {
    case 'ingestion.status':
      await applyIngestionStatusUpdate({
        workspaceId: event.workspace_id,
        sourceId: event.data.source_id,
        status: event.data.status,
        error: event.data.error,
      });
      break;
    case 'unknown':
      getLogger().warn(
        { eventId: event.event_id, type: event.type, workspaceId: event.workspace_id },
        'Ignoring unknown AI webhook event type',
      );
      break;
  }

  // Record deduplication only after successful handling so failed deliveries can be retried.
  markWebhookEventProcessed({ eventId: event.event_id });
}
