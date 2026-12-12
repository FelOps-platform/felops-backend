import { getConfig } from '../../../config/env.js';
import {
  dispatchKnowledgeSourceHttp,
  purgeKnowledgeSourceHttp,
  retryKnowledgeSourceIngestionHttp,
} from './knowledge-http-client.js';
import type {
  AiKnowledgeSourceType,
  DispatchKnowledgeSourceInput,
  PurgeKnowledgeSourceInput,
  RetryKnowledgeSourceInput,
} from './knowledge-http-client.js';
import {
  dispatchKnowledgeSourceMock,
  purgeKnowledgeSourceMock,
  retryKnowledgeSourceIngestionMock,
} from './knowledge-mock-client.js';

export type {
  AiKnowledgeSourceType,
  DispatchKnowledgeSourceInput,
  PurgeKnowledgeSourceInput,
  RetryKnowledgeSourceInput,
};

export async function dispatchKnowledgeSource(input: DispatchKnowledgeSourceInput): Promise<void> {
  const config = getConfig();
  if (config.AI_SERVICE_MODE === 'mock') {
    return dispatchKnowledgeSourceMock(input);
  }
  return dispatchKnowledgeSourceHttp(input, {
    baseUrl: config.AI_SERVICE_BASE_URL,
    token: config.BACKEND_IDENTITY_TOKEN,
  });
}

export async function retryKnowledgeSourceIngestion(
  input: RetryKnowledgeSourceInput,
): Promise<void> {
  const config = getConfig();
  if (config.AI_SERVICE_MODE === 'mock') {
    return retryKnowledgeSourceIngestionMock(input);
  }
  return retryKnowledgeSourceIngestionHttp(input, {
    baseUrl: config.AI_SERVICE_BASE_URL,
    token: config.BACKEND_IDENTITY_TOKEN,
  });
}

export async function purgeKnowledgeSource(input: PurgeKnowledgeSourceInput): Promise<void> {
  const config = getConfig();
  if (config.AI_SERVICE_MODE === 'mock') {
    return purgeKnowledgeSourceMock(input);
  }
  return purgeKnowledgeSourceHttp(input, {
    baseUrl: config.AI_SERVICE_BASE_URL,
    token: config.BACKEND_IDENTITY_TOKEN,
  });
}
