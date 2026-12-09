export const MAX_IDEMPOTENCY_KEY_LENGTH = 255;

// Kept well below Heroku's 30s router H12 timeout to leave headroom for DB I/O and network hops.
export const TOOL_EXECUTION_TIMEOUT_MS = 20_000;
// 1 initial attempt + 2 retries = 3 total attempts.
export const TOOL_EXECUTION_RETRY_DELAYS_MS = [200, 400] as const;

export const MAX_EXECUTION_ERROR_CODE_LENGTH = 64;
export const MAX_EXECUTION_ERROR_MESSAGE_LENGTH = 1_000;
// Cap persisted provider JSONB results to protect 512 MB dyno RAM and Postgres storage.
export const MAX_EXECUTION_RESULT_BYTES = 64 * 1024;

export const INTERNAL_SIDE_EFFECT_MAP = {
  read: 'read-only',
  write: 'side-effecting',
} as const;

export const INTERNAL_EXECUTION_ERROR_CODES = {
  INTEGRATION_NOT_CONNECTED: 'integration_not_connected',
  PROVIDER_TIMEOUT: 'PROVIDER_TIMEOUT',
  RESULT_TOO_LARGE: 'RESULT_TOO_LARGE',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
} as const;

export const INTERNAL_EXECUTION_ERROR_MESSAGES = {
  INTEGRATION_NOT_CONNECTED: 'Integration is not connected',
  PROVIDER_TIMEOUT: 'Tool execution timed out',
  RESULT_TOO_LARGE: 'Tool execution result exceeded maximum allowed size',
  UNEXPECTED_ERROR: 'Unexpected tool execution error',
  DEFAULT_FAILURE: 'Tool execution failed',
} as const;

export const INTERNAL_NOT_FOUND_RESOURCES = {
  WORKSPACE: 'workspace',
  AGENT: 'agent',
  CONVERSATION: 'conversation',
} as const;
