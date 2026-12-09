import { getLogger } from '../../../config/logger.js';
import type {
  DispatchKnowledgeSourceInput,
  PurgeKnowledgeSourceInput,
  RetryKnowledgeSourceInput,
} from './knowledge-http-client.js';

export interface MockIngestionCompletionEvent {
  workspaceId: number;
  sourceId: number;
  status: 'ready';
  chunks: number;
  error: null;
}

export type MockIngestionCompletionHandler = (
  event: MockIngestionCompletionEvent,
) => Promise<void> | void;

export const MOCK_INGESTION_DELAY_MS = 1_000;

let completionHandler: MockIngestionCompletionHandler | null = null;

export function registerMockIngestionCompletionHandler(
  handler: MockIngestionCompletionHandler | null,
): void {
  completionHandler = handler;
}

export async function dispatchKnowledgeSourceMock(
  input: DispatchKnowledgeSourceInput,
): Promise<void> {
  getLogger().info(
    { workspaceId: input.workspaceId, sourceId: input.sourceId, type: input.type },
    'AI Service mock accepted knowledge source dispatch',
  );
  scheduleMockCompletion({ workspaceId: input.workspaceId, sourceId: input.sourceId });
}

export async function retryKnowledgeSourceIngestionMock(
  input: RetryKnowledgeSourceInput,
): Promise<void> {
  getLogger().info(
    { workspaceId: input.workspaceId, sourceId: input.sourceId },
    'AI Service mock accepted knowledge source retry',
  );
  scheduleMockCompletion({ workspaceId: input.workspaceId, sourceId: input.sourceId });
}

export async function purgeKnowledgeSourceMock(input: PurgeKnowledgeSourceInput): Promise<void> {
  getLogger().info(
    { workspaceId: input.workspaceId, sourceId: input.sourceId },
    'AI Service mock purged knowledge source',
  );
}

function scheduleMockCompletion(input: { workspaceId: number; sourceId: number }): void {
  if (!completionHandler) {
    return;
  }

  const timer = setTimeout(() => {
    const handler = completionHandler;
    if (!handler) {
      return;
    }
    void Promise.resolve()
      .then(() =>
        handler({
          workspaceId: input.workspaceId,
          sourceId: input.sourceId,
          status: 'ready',
          chunks: 1,
          error: null,
        }),
      )
      .catch((err: unknown) => {
        getLogger().error(
          { err, workspaceId: input.workspaceId, sourceId: input.sourceId },
          'AI Service mock ingestion completion failed',
        );
      });
  }, MOCK_INGESTION_DELAY_MS);

  timer.unref();
}
