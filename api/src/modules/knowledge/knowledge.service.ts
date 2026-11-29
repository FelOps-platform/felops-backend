import { updateKnowledgeSourceIngestionStatus } from './knowledge.repository.js';
import type { KnowledgeSourceStatus } from './knowledge.repository.js';

const MAX_ERROR_MESSAGE_LENGTH = 1000;

export interface ApplyIngestionStatusUpdateInput {
  workspaceId: number;
  sourceId: number;
  status: KnowledgeSourceStatus;
  error?: string | null;
}

export async function applyIngestionStatusUpdate(
  input: ApplyIngestionStatusUpdateInput,
): Promise<void> {
  const errorMessage =
    input.status === 'failed' && input.error
      ? input.error.slice(0, MAX_ERROR_MESSAGE_LENGTH)
      : null;

  await updateKnowledgeSourceIngestionStatus({
    workspaceId: input.workspaceId,
    sourceId: input.sourceId,
    status: input.status,
    errorMessage,
  });
}
