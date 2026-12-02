export const KNOWLEDGE_SOURCE_TYPES = ['pdf', 'docx', 'txt', 'url'] as const;
export const KNOWLEDGE_FILE_TYPES = ['pdf', 'docx', 'txt'] as const;
export const KNOWLEDGE_AVAILABILITIES = ['processing', 'ready', 'failed'] as const;

export const KNOWLEDGE_RESOURCE_NAME = 'knowledge_source';

export const MAX_KNOWLEDGE_NAME_LENGTH = 255;
export const MAX_KNOWLEDGE_DESCRIPTION_LENGTH = 1000;
export const MAX_KNOWLEDGE_SEARCH_LENGTH = 255;
export const MAX_ERROR_MESSAGE_LENGTH = 1000;

export const SIGNED_DOWNLOAD_URL_TTL_SECONDS = 1800;
