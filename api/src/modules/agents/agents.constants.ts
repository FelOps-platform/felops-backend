export const MAX_AGENT_NAME_LENGTH = 50;
export const MAX_AGENT_INSTRUCTIONS_LENGTH = 8000;
export const MAX_TOOL_KEY_LENGTH = 100;
export const INSTRUCTION_SUMMARY_MAX_LENGTH = 100;
export const DEFAULT_AGENTS_PAGE = 1;
export const DEFAULT_AGENTS_LIMIT = 20;
export const MAX_AGENTS_LIMIT = 100;
export const MAX_AGENT_SEARCH_LENGTH = 100;
export const AGENT_RESOURCE_NAME = 'agent' as const;

export const AGENT_ERROR_CODES = {
  DUPLICATE_NAME: 'DUPLICATE_NAME',
} as const;

export const DEFAULT_AGENT_CONFIG_INSTRUCTIONS = {
  language_constraints: 'Follow the agent instructions and workspace policies.',
  locale: 'en',
  response_format: 'Concise and friendly.',
} as const;
