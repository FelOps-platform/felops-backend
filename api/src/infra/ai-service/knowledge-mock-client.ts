import { getLogger } from '../../config/logger.js';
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
const pendingTimers = new Map<string, ReturnType<typeof setTimeout>>();

export function registerMockIngestionCompletionHandler(
  handler: MockIngestionCompletionHandler | null,
): void {
  completionHandler = handler;
  if (handler === null) {
    clearPendingMockIngestions();
  }
}

export function clearPendingMockIngestions(): void {
  for (const timer of pendingTimers.values()) {
    clearTimeout(timer);
  }
  pendingTimers.clear();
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
  cancelPendingMockIngestion({ workspaceId: input.workspaceId, sourceId: input.sourceId });
  getLogger().info(
    { workspaceId: input.workspaceId, sourceId: input.sourceId },
    'AI Service mock purged knowledge source',
  );
}

function getTimerKey(input: { workspaceId: number; sourceId: number }): string {
  return `${input.workspaceId}:${input.sourceId}`;
}

function cancelPendingMockIngestion(input: { workspaceId: number; sourceId: number }): void {
  const key = getTimerKey(input);
  const existing = pendingTimers.get(key);
  if (existing !== undefined) {
    clearTimeout(existing);
    pendingTimers.delete(key);
  }
}

function scheduleMockCompletion(input: { workspaceId: number; sourceId: number }): void {
  if (!completionHandler) {
    return;
  }

  cancelPendingMockIngestion(input);
  const key = getTimerKey(input);
  const timer = setTimeout(() => {
    pendingTimers.delete(key);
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
  pendingTimers.set(key, timer);
}
