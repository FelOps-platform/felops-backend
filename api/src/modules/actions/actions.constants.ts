export const ACTION_RESOURCE_NAME = 'action';

export const ACTION_ERROR_CODES = {
  ACTION_UNAVAILABLE: 'ACTION_UNAVAILABLE',
} as const;

export const MAX_TOOL_KEY_LENGTH = 100;
export const MAX_INTEGRATION_KEY_LENGTH = 50;
export const MAX_ACTION_SEARCH_LENGTH = 100;

export const ACTION_CATEGORY_VALUES = [
  'ecommerce',
  'crm',
  'messaging',
  'accounting',
  'support',
  'productivity',
  'general',
] as const;

export const ACTION_AVAILABILITY_VALUES = ['enabled', 'disabled', 'unavailable'] as const;
export const ACTION_SIDE_EFFECT_VALUES = ['read', 'write'] as const;
export const EXECUTION_STATUS_VALUES = ['running', 'succeeded', 'failed'] as const;
