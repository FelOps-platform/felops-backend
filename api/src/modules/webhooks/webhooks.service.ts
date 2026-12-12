import { getDb } from '../../config/db.js';
import { getLogger } from '../../config/logger.js';
import {
  reconcileApprovalResolved,
  recordApprovalRequired,
} from '../approvals/approvals.service.js';
import { applyIngestionStatusUpdate } from '../knowledge/knowledge.service.js';
import { claimWebhookEvent } from './webhooks.repository.js';
import type { AiWebhookEvent } from './webhooks.schemas.js';

type WebhookHandlingOutcome =
  | { kind: 'handled' }
  | { kind: 'duplicate' }
  | { kind: 'unknown' }
  | {
      kind: 'missing_conversation';
      agentId: number;
      conversationId: number;
      approvalId: string;
    };

export async function handleAiWebhookEvent(event: AiWebhookEvent): Promise<void> {
  const eventType = event.type === 'unknown' ? event.rawType : event.type;

  // Claim event_id and apply DB updates in one transaction so retries are safe across restarts and replicas.
  const outcome = await getDb().transaction(async (tx): Promise<WebhookHandlingOutcome> => {
    const isFirstDelivery = await claimWebhookEvent({ eventId: event.event_id, eventType }, tx);
    if (!isFirstDelivery) {
      return { kind: 'duplicate' };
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
        return { kind: 'handled' };
      case 'approval.required': {
        const result = await recordApprovalRequired(
          {
            workspaceId: event.workspace_id,
            agentId: event.agent_id,
            conversationId: event.conversation_id,
            jobId: event.job_id,
            approvalId: event.data.approval_id,
            toolKey: event.data.tool_key,
            integrationKey: event.data.integration_key,
            params: event.data.params,
            effectSummary: event.data.effect_summary,
            requestedAt: new Date(event.ts),
          },
          tx,
        );
        if (result === 'missing_conversation') {
          return {
            kind: 'missing_conversation',
            agentId: event.agent_id,
            conversationId: event.conversation_id,
            approvalId: event.data.approval_id,
          };
        }
        return { kind: 'handled' };
      }
      case 'approval.resolved':
        await reconcileApprovalResolved(
          {
            workspaceId: event.workspace_id,
            approvalId: event.data.approval_id,
            decision: event.data.decision,
            approverId: event.data.approver_id,
            decidedAt: new Date(event.ts),
          },
          tx,
        );
        return { kind: 'handled' };
      case 'unknown':
        return { kind: 'unknown' };
    }
  });

  if (outcome.kind === 'unknown') {
    getLogger().warn(
      { eventId: event.event_id, type: eventType, workspaceId: event.workspace_id },
      'Ignoring unknown AI webhook event type',
    );
  } else if (outcome.kind === 'missing_conversation') {
    getLogger().warn(
      {
        eventId: event.event_id,
        workspaceId: event.workspace_id,
        agentId: outcome.agentId,
        conversationId: outcome.conversationId,
        approvalId: outcome.approvalId,
      },
      'Ignoring approval.required webhook for missing conversation',
    );
  }
}
