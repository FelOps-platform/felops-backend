import { getDb } from '../../config/db.js';
import type { DbExecutor } from '../../config/db.js';
import { getLogger } from '../../config/logger.js';
import { ConflictError, NotFoundError, UnprocessableEntityError } from '../../errors/app-error.js';
import { getActionCatalog } from '../actions/action-catalog.js';
import type { ActionCatalogEntry } from '../actions/action-catalog.js';
import { ACTION_ERROR_CODES } from '../actions/actions.constants.js';
import { findWorkspaceActionSetting } from '../actions/actions.repository.js';
import {
  executeProviderTool,
  findWorkspaceConnectionStatus,
  markWorkspaceConnectionInvalid,
} from '../integrations/provider-registry.js';
import type { ToolExecutionOutcome } from '../integrations/provider-registry.js';
import {
  INTERNAL_EXECUTION_ERROR_CODES,
  INTERNAL_EXECUTION_ERROR_MESSAGES,
  INTERNAL_NOT_FOUND_RESOURCES,
  MAX_EXECUTION_ERROR_CODE_LENGTH,
  MAX_EXECUTION_ERROR_MESSAGE_LENGTH,
  MAX_EXECUTION_RESULT_BYTES,
  TOOL_EXECUTION_RETRY_DELAYS_MS,
  TOOL_EXECUTION_TIMEOUT_MS,
} from './internal.constants.js';
import { toStoredInternalExecutionDto } from './internal.mapper.js';
import type { InternalExecutionDto } from './internal.mapper.js';
import {
  findExecutionByIdempotencyKey,
  findToolCallTenancy,
  hasAgentActionGrant,
  insertRunningExecution,
  markExecutionFailed,
  markExecutionSucceeded,
  resetTerminalExecutionToRunning,
} from './internal.repository.js';
import type { ExecutionRecord, ToolCallTenancyRecord } from './internal.repository.js';

export interface CallInternalToolParams {
  workspaceId: number;
  agentId: number;
  conversationId: number;
  integrationKey: string;
  toolKey: string;
  arguments: Record<string, unknown>;
  idempotencyKey: string;
}

type ExecutionRunOutcome =
  | { kind: 'succeeded'; result: Record<string, unknown> }
  | { kind: 'auth_failed'; errorCode: string; errorMessage: string; retryable: false }
  | { kind: 'failed'; errorCode: string; errorMessage: string; retryable: boolean };

type ClaimExecutionResult =
  { kind: 'claimed'; executionId: number } | { kind: 'existing'; execution: InternalExecutionDto };

export async function callInternalTool(
  input: CallInternalToolParams,
): Promise<InternalExecutionDto> {
  // Run tenancy verification and idempotency lookup concurrently; still enforce 404 -> 422 -> 409/202/200 order.
  const [tenancy, existing] = await Promise.all([
    findToolCallTenancy({
      workspaceId: input.workspaceId,
      agentId: input.agentId,
      conversationId: input.conversationId,
    }),
    findExecutionByIdempotencyKey({
      workspaceId: input.workspaceId,
      idempotencyKey: input.idempotencyKey,
    }),
  ]);

  const { entry, validatedArguments } = validateTenancyAndTool({ input, tenancy });

  // Replay an in-flight or already-terminal write receipt before checking live grants/settings,
  // so retrying a dropped response never tells felops-ai an already-executed write failed.
  if (existing) {
    assertMatchingExecutionIdentity(existing, input);
    if (existing.status === 'running' || entry.sideEffect === 'write') {
      return toStoredInternalExecutionDto(existing);
    }
  }

  const connectionStatus = await assertActionPermittedAndReadConnection(input);

  const claim = await claimExecutionSlot({
    input,
    entry,
    validatedArguments,
    existing,
  });
  if (claim.kind === 'existing') {
    return claim.execution;
  }

  return executeAndFinalize({
    executionId: claim.executionId,
    workspaceId: input.workspaceId,
    agentId: input.agentId,
    conversationId: input.conversationId,
    integrationKey: input.integrationKey,
    toolKey: input.toolKey,
    arguments: validatedArguments,
    connectionStatus,
  });
}

function validateTenancyAndTool(params: {
  input: CallInternalToolParams;
  tenancy: ToolCallTenancyRecord | null;
}): { entry: ActionCatalogEntry; validatedArguments: Record<string, unknown> } {
  const { input, tenancy } = params;
  if (!tenancy) {
    throw createNotFoundError(INTERNAL_NOT_FOUND_RESOURCES.WORKSPACE);
  }
  if (tenancy.agentId === null) {
    throw createNotFoundError(INTERNAL_NOT_FOUND_RESOURCES.AGENT);
  }
  if (tenancy.conversationId === null) {
    throw createNotFoundError(INTERNAL_NOT_FOUND_RESOURCES.CONVERSATION);
  }

  const entry = getActionCatalog().get(input.toolKey);
  if (!entry || entry.deprecated) {
    throw new UnprocessableEntityError('Unknown or deprecated tool', 'VALIDATION_ERROR', [
      { field: 'toolKey', code: 'invalid_value' },
    ]);
  }
  if (entry.integrationKey !== input.integrationKey) {
    throw new UnprocessableEntityError(
      'Integration key does not match catalog tool',
      'VALIDATION_ERROR',
      [{ field: 'integrationKey', code: 'invalid_value' }],
    );
  }

  const parsed = entry.inputSchema.safeParse(input.arguments);
  if (!parsed.success) {
    const details = parsed.error.issues.map((issue) => ({
      field: ['arguments', ...issue.path.map(String)].join('.'),
      code: issue.code,
    }));
    throw new UnprocessableEntityError('Invalid tool arguments', 'VALIDATION_ERROR', details, {
      cause: parsed.error,
    });
  }

  return { entry, validatedArguments: parsed.data };
}

async function assertActionPermittedAndReadConnection(input: {
  workspaceId: number;
  agentId: number;
  integrationKey: string;
  toolKey: string;
}): Promise<'connected' | 'invalid' | null> {
  const [hasGrant, setting, connectionStatus] = await Promise.all([
    hasAgentActionGrant({ agentId: input.agentId, toolKey: input.toolKey }),
    findWorkspaceActionSetting({ workspaceId: input.workspaceId, toolKey: input.toolKey }),
    findWorkspaceConnectionStatus({
      workspaceId: input.workspaceId,
      integrationKey: input.integrationKey,
    }),
  ]);
  if (!hasGrant || setting?.enabled === false) {
    throw createActionUnavailableError();
  }
  return connectionStatus;
}

async function claimExecutionSlot(params: {
  input: CallInternalToolParams;
  entry: ActionCatalogEntry;
  validatedArguments: Record<string, unknown>;
  existing: ExecutionRecord | null;
}): Promise<ClaimExecutionResult> {
  const { input, entry, validatedArguments } = params;

  if (params.existing) {
    return claimReadReset({
      workspaceId: input.workspaceId,
      executionId: params.existing.id,
      toolArguments: validatedArguments,
    });
  }

  const inserted = await insertRunningExecution({
    workspaceId: input.workspaceId,
    agentId: input.agentId,
    conversationId: input.conversationId,
    integrationKey: input.integrationKey,
    toolKey: input.toolKey,
    toolArguments: validatedArguments,
    idempotencyKey: input.idempotencyKey,
  });
  if (inserted) {
    return { kind: 'claimed', executionId: inserted.id };
  }

  const raced = await findExecutionByIdempotencyKey({
    workspaceId: input.workspaceId,
    idempotencyKey: input.idempotencyKey,
  });
  if (!raced) {
    throw new ConflictError('Execution record could not be claimed', 'CONFLICT');
  }

  assertMatchingExecutionIdentity(raced, input);

  if (raced.status === 'running' || entry.sideEffect === 'write') {
    return { kind: 'existing', execution: toStoredInternalExecutionDto(raced) };
  }

  return claimReadReset({
    workspaceId: input.workspaceId,
    executionId: raced.id,
    toolArguments: validatedArguments,
  });
}

async function claimReadReset(input: {
  workspaceId: number;
  executionId: number;
  toolArguments: Record<string, unknown>;
}): Promise<ClaimExecutionResult> {
  // Read-only calls deduplicate only while running; once terminal they reset and run live.
  const reset = await resetTerminalExecutionToRunning(input);
  if (!reset) {
    return { kind: 'existing', execution: { id: input.executionId, status: 'running' } };
  }
  return { kind: 'claimed', executionId: reset.id };
}

function assertMatchingExecutionIdentity(
  existing: ExecutionRecord,
  input: CallInternalToolParams,
): void {
  if (
    existing.toolKey !== input.toolKey ||
    existing.integrationKey !== input.integrationKey ||
    existing.agentId !== input.agentId ||
    existing.conversationId !== input.conversationId
  ) {
    throw new ConflictError('Idempotency key already used for a different tool call', 'CONFLICT');
  }
}

async function executeAndFinalize(input: {
  executionId: number;
  workspaceId: number;
  agentId: number;
  conversationId: number;
  integrationKey: string;
  toolKey: string;
  arguments: Record<string, unknown>;
  connectionStatus: 'connected' | 'invalid' | null;
}): Promise<InternalExecutionDto> {
  const outcome = await runClaimedExecution(input);
  const finishedAt = new Date();

  if (outcome.kind === 'succeeded') {
    try {
      const serialized = JSON.stringify(outcome.result);
      const resultBytes = Buffer.byteLength(serialized, 'utf8');
      if (resultBytes > MAX_EXECUTION_RESULT_BYTES) {
        getLogger().warn(
          {
            executionId: input.executionId,
            workspaceId: input.workspaceId,
            agentId: input.agentId,
            conversationId: input.conversationId,
            integrationKey: input.integrationKey,
            toolKey: input.toolKey,
            resultBytes,
            maxResultBytes: MAX_EXECUTION_RESULT_BYTES,
          },
          'Tool execution result exceeded maximum allowed size',
        );
        return persistFailureOutcome({
          workspaceId: input.workspaceId,
          executionId: input.executionId,
          errorCode: INTERNAL_EXECUTION_ERROR_CODES.RESULT_TOO_LARGE,
          errorMessage: INTERNAL_EXECUTION_ERROR_MESSAGES.RESULT_TOO_LARGE,
          retryable: false,
          finishedAt,
        });
      }

      await markExecutionSucceeded({
        workspaceId: input.workspaceId,
        executionId: input.executionId,
        result: outcome.result,
        finishedAt,
      });
      return { id: input.executionId, status: 'succeeded', result: outcome.result };
    } catch (err) {
      logUnexpectedExecutionError(input, err);
      const fallback = unexpectedFailureOutcome();
      return persistFailureOutcome({
        workspaceId: input.workspaceId,
        executionId: input.executionId,
        errorCode: fallback.errorCode,
        errorMessage: fallback.errorMessage,
        retryable: fallback.retryable,
        finishedAt,
      });
    }
  }

  if (outcome.kind === 'auth_failed') {
    return getDb().transaction(async (tx) => {
      await markWorkspaceConnectionInvalid(
        { workspaceId: input.workspaceId, integrationKey: input.integrationKey },
        tx,
      );
      return persistFailureOutcome(
        {
          workspaceId: input.workspaceId,
          executionId: input.executionId,
          errorCode: outcome.errorCode,
          errorMessage: outcome.errorMessage,
          retryable: false,
          finishedAt,
        },
        tx,
      );
    });
  }

  return persistFailureOutcome({
    workspaceId: input.workspaceId,
    executionId: input.executionId,
    errorCode: outcome.errorCode,
    errorMessage: outcome.errorMessage,
    retryable: outcome.retryable,
    finishedAt,
  });
}

async function persistFailureOutcome(
  input: {
    workspaceId: number;
    executionId: number;
    errorCode: string;
    errorMessage: string;
    retryable: boolean;
    finishedAt: Date;
  },
  tx?: DbExecutor,
): Promise<InternalExecutionDto> {
  await markExecutionFailed(input, tx);
  return {
    id: input.executionId,
    status: 'failed',
    error: {
      code: input.errorCode,
      message: input.errorMessage,
      retryable: input.retryable,
    },
  };
}

async function runClaimedExecution(input: {
  executionId: number;
  workspaceId: number;
  agentId: number;
  conversationId: number;
  integrationKey: string;
  toolKey: string;
  arguments: Record<string, unknown>;
  connectionStatus: 'connected' | 'invalid' | null;
}): Promise<ExecutionRunOutcome> {
  if (input.connectionStatus !== 'connected') {
    return {
      kind: 'failed',
      errorCode: INTERNAL_EXECUTION_ERROR_CODES.INTEGRATION_NOT_CONNECTED,
      errorMessage: INTERNAL_EXECUTION_ERROR_MESSAGES.INTEGRATION_NOT_CONNECTED,
      retryable: false,
    };
  }

  const signal = AbortSignal.timeout(TOOL_EXECUTION_TIMEOUT_MS);

  for (let attempt = 0; attempt <= TOOL_EXECUTION_RETRY_DELAYS_MS.length; attempt += 1) {
    if (signal.aborted) {
      return timeoutFailureOutcome();
    }

    let providerOutcome: ToolExecutionOutcome;
    try {
      providerOutcome = await raceWithAbort(
        executeProviderTool({
          workspaceId: input.workspaceId,
          integrationKey: input.integrationKey,
          toolKey: input.toolKey,
          arguments: input.arguments,
          signal,
        }),
        signal,
      );
    } catch (err) {
      if (signal.aborted) {
        return timeoutFailureOutcome();
      }
      logUnexpectedExecutionError(input, err);
      return unexpectedFailureOutcome();
    }

    if (providerOutcome.ok || providerOutcome.kind !== 'transient') {
      return mapNonTransientOutcome(providerOutcome);
    }

    const retryDelayMs = TOOL_EXECUTION_RETRY_DELAYS_MS[attempt];
    if (retryDelayMs === undefined) {
      return {
        kind: 'failed',
        errorCode: truncate(providerOutcome.code, MAX_EXECUTION_ERROR_CODE_LENGTH),
        errorMessage: truncate(providerOutcome.message, MAX_EXECUTION_ERROR_MESSAGE_LENGTH),
        retryable: true,
      };
    }

    try {
      await sleepWithAbort(retryDelayMs, signal);
    } catch {
      return timeoutFailureOutcome();
    }
  }

  return unexpectedFailureOutcome();
}

function mapNonTransientOutcome(
  outcome: Exclude<ToolExecutionOutcome, { readonly ok: false; readonly kind: 'transient' }>,
): ExecutionRunOutcome {
  if (outcome.ok) {
    return { kind: 'succeeded', result: outcome.result };
  }
  if (outcome.kind === 'auth_failed') {
    return {
      kind: 'auth_failed',
      errorCode: INTERNAL_EXECUTION_ERROR_CODES.INTEGRATION_NOT_CONNECTED,
      errorMessage: truncate(outcome.message, MAX_EXECUTION_ERROR_MESSAGE_LENGTH),
      retryable: false,
    };
  }
  if (outcome.kind === 'not_connected') {
    return {
      kind: 'failed',
      errorCode: INTERNAL_EXECUTION_ERROR_CODES.INTEGRATION_NOT_CONNECTED,
      errorMessage: truncate(outcome.message, MAX_EXECUTION_ERROR_MESSAGE_LENGTH),
      retryable: false,
    };
  }
  return {
    kind: 'failed',
    errorCode: truncate(outcome.code, MAX_EXECUTION_ERROR_CODE_LENGTH),
    errorMessage: truncate(outcome.message, MAX_EXECUTION_ERROR_MESSAGE_LENGTH),
    retryable: false,
  };
}

async function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    // Prevent an unhandledRejection crash if the already-started provider promise rejects later.
    void promise.catch(() => {});
    throw signal.reason ?? new DOMException('Aborted', 'AbortError');
  }

  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        onAbort = () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
        signal.addEventListener('abort', onAbort, { once: true });
      }),
    ]);
  } finally {
    if (onAbort) {
      signal.removeEventListener('abort', onAbort);
    }
  }
}

function sleepWithAbort(delayMs: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
  }

  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, delayMs);

    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function logUnexpectedExecutionError(
  context: {
    executionId: number;
    workspaceId: number;
    agentId: number;
    conversationId: number;
    integrationKey: string;
    toolKey: string;
  },
  err: unknown,
): void {
  getLogger().error(
    {
      err,
      executionId: context.executionId,
      workspaceId: context.workspaceId,
      agentId: context.agentId,
      conversationId: context.conversationId,
      integrationKey: context.integrationKey,
      toolKey: context.toolKey,
    },
    'Unexpected tool execution error',
  );
}

function timeoutFailureOutcome(): ExecutionRunOutcome {
  return {
    kind: 'failed',
    errorCode: INTERNAL_EXECUTION_ERROR_CODES.PROVIDER_TIMEOUT,
    errorMessage: INTERNAL_EXECUTION_ERROR_MESSAGES.PROVIDER_TIMEOUT,
    retryable: true,
  };
}

function unexpectedFailureOutcome(): Extract<ExecutionRunOutcome, { kind: 'failed' }> {
  return {
    kind: 'failed',
    errorCode: INTERNAL_EXECUTION_ERROR_CODES.INTERNAL_ERROR,
    errorMessage: INTERNAL_EXECUTION_ERROR_MESSAGES.UNEXPECTED_ERROR,
    retryable: false,
  };
}

function createNotFoundError(resource: string): NotFoundError {
  return new NotFoundError(`${resource} not found`, 'NOT_FOUND', [{ resource }]);
}

function createActionUnavailableError(): UnprocessableEntityError {
  return new UnprocessableEntityError(
    'Action is not available for this agent or workspace',
    ACTION_ERROR_CODES.ACTION_UNAVAILABLE,
  );
}

function truncate(value: string, maxLength: number): string {
  return value.length <= maxLength ? value : value.slice(0, maxLength);
}
