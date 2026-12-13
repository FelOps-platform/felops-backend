export const APPROVAL_RESOURCE_NAME = 'approval' as const;

export const APPROVAL_ERROR_CODES = {
  ALREADY_DECIDED: 'ALREADY_DECIDED',
} as const;

export const APPROVAL_DECISION_VALUES = ['approved', 'rejected'] as const;

export const APPROVAL_STATUS_FILTER_VALUES = [
  'pending',
  'decided',
  'approved',
  'rejected',
] as const;

export const MAX_APPROVAL_NOTE_LENGTH = 1000;
export const MAX_EFFECT_SUMMARY_LENGTH = 1000;
export const MAX_APPROVAL_JOB_ID_LENGTH = 64;
