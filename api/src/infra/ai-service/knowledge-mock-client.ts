import { getLogger } from '../../config/logger.js';
import type {
  DispatchKnowledgeSourceInput,
  PurgeKnowledgeSourceInput,
  RetryKnowledgeSourceInput,
} from './knowledge-http-client.js';

export async function dispatchKnowledgeSourceMock(
  input: DispatchKnowledgeSourceInput,
): Promise<void> {
  getLogger().info(
    { workspaceId: input.workspaceId, sourceId: input.sourceId, type: input.type },
    'AI Service mock accepted knowledge source dispatch',
  );
}

export async function retryKnowledgeSourceIngestionMock(
  input: RetryKnowledgeSourceInput,
): Promise<void> {
  getLogger().info(
    { workspaceId: input.workspaceId, sourceId: input.sourceId },
    'AI Service mock accepted knowledge source retry',
  );
}

export async function purgeKnowledgeSourceMock(input: PurgeKnowledgeSourceInput): Promise<void> {
  getLogger().info(
    { workspaceId: input.workspaceId, sourceId: input.sourceId },
    'AI Service mock purged knowledge source',
  );
}
