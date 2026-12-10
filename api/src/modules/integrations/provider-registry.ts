import { and, eq } from 'drizzle-orm';
import { getDb } from '../../config/db.js';
import type { DbExecutor } from '../../config/db.js';
import { workspacesIntegrations } from '../../database/integrations.js';

export type IntegrationConnectionStatus = 'connected' | 'invalid';

export interface WorkspaceConnectionStatusRecord {
  integrationKey: string;
  status: IntegrationConnectionStatus;
}

export interface ToolExecutionRequest {
  readonly workspaceId: number;
  readonly integrationKey: string;
  readonly toolKey: string;
  readonly arguments: Record<string, unknown>;
  readonly signal?: AbortSignal;
}

export type ToolExecutionOutcome =
  | { readonly ok: true; readonly result: Record<string, unknown> }
  | { readonly ok: false; readonly kind: 'auth_failed'; readonly message: string }
  | { readonly ok: false; readonly kind: 'not_connected'; readonly message: string }
  | {
      readonly ok: false;
      readonly kind: 'transient';
      readonly code: string;
      readonly message: string;
    }
  | {
      readonly ok: false;
      readonly kind: 'terminal';
      readonly code: string;
      readonly message: string;
    };

export type ProviderToolExecutor = (request: ToolExecutionRequest) => Promise<ToolExecutionOutcome>;

const executorsByIntegrationKey = new Map<string, ProviderToolExecutor>();

export function registerProviderExecutor(
  integrationKey: string,
  executor: ProviderToolExecutor,
): void {
  executorsByIntegrationKey.set(integrationKey, executor);
}

export function resetProviderExecutors(): void {
  executorsByIntegrationKey.clear();
}

export async function executeProviderTool(
  request: ToolExecutionRequest,
): Promise<ToolExecutionOutcome> {
  const executor = executorsByIntegrationKey.get(request.integrationKey);
  if (!executor) {
    return {
      ok: false,
      kind: 'terminal',
      code: 'PROVIDER_NOT_IMPLEMENTED',
      message: `No provider executor registered for integration "${request.integrationKey}".`,
    };
  }
  return executor(request);
}

export async function findWorkspaceConnectionStatus(
  input: { workspaceId: number; integrationKey: string },
  tx: DbExecutor = getDb(),
): Promise<IntegrationConnectionStatus | null> {
  const [row] = await tx
    .select({ status: workspacesIntegrations.status })
    .from(workspacesIntegrations)
    .where(
      and(
        eq(workspacesIntegrations.workspaceId, input.workspaceId),
        eq(workspacesIntegrations.integrationKey, input.integrationKey),
      ),
    )
    .limit(1);

  return row?.status ?? null;
}

export async function lockWorkspaceConnectionStatus(
  input: { workspaceId: number; integrationKey: string },
  tx: DbExecutor = getDb(),
): Promise<IntegrationConnectionStatus | null> {
  const [row] = await tx
    .select({ status: workspacesIntegrations.status })
    .from(workspacesIntegrations)
    .where(
      and(
        eq(workspacesIntegrations.workspaceId, input.workspaceId),
        eq(workspacesIntegrations.integrationKey, input.integrationKey),
      ),
    )
    .for('update')
    .limit(1);

  return row?.status ?? null;
}

export async function listWorkspaceConnections(
  workspaceId: number,
  tx: DbExecutor = getDb(),
): Promise<WorkspaceConnectionStatusRecord[]> {
  return tx
    .select({
      integrationKey: workspacesIntegrations.integrationKey,
      status: workspacesIntegrations.status,
    })
    .from(workspacesIntegrations)
    .where(eq(workspacesIntegrations.workspaceId, workspaceId));
}

export async function markWorkspaceConnectionInvalid(
  input: { workspaceId: number; integrationKey: string },
  tx: DbExecutor = getDb(),
): Promise<boolean> {
  const updated = await tx
    .update(workspacesIntegrations)
    .set({ status: 'invalid' })
    .where(
      and(
        eq(workspacesIntegrations.workspaceId, input.workspaceId),
        eq(workspacesIntegrations.integrationKey, input.integrationKey),
      ),
    )
    .returning({ integrationKey: workspacesIntegrations.integrationKey });

  return updated.length > 0;
}
