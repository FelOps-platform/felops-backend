import type { SupportedLocale } from '../../shared/locale.js';
import { resolveActionTranslations } from '../actions/action-catalog.js';
import type { ActionCatalogEntry } from '../actions/action-catalog.js';
import type { ExecutionSummaryRecord } from './executions.repository.js';
import type { ExecutionStatus } from './executions.schemas.js';

export interface ExecutionSummaryDto {
  id: number;
  agentId: number;
  agentName: string;
  conversationId: number;
  integrationKey: string;
  integrationName: string | null;
  toolKey: string;
  actionName: string | null;
  status: ExecutionStatus;
  errorCode: string | null;
  errorMessage: string | null;
  retryable: boolean | null;
  createdAt: string;
  finishedAt: string | null;
}

export function toExecutionSummaryDto(input: {
  record: ExecutionSummaryRecord;
  entry: ActionCatalogEntry | undefined;
  locale: SupportedLocale;
}): ExecutionSummaryDto {
  const { record, entry, locale } = input;
  return {
    id: record.id,
    agentId: record.agentId,
    agentName: record.agentName,
    conversationId: record.conversationId,
    integrationKey: record.integrationKey,
    integrationName: entry?.integrationName ?? null,
    toolKey: record.toolKey,
    actionName: entry ? resolveActionTranslations(entry, locale).name : null,
    status: record.status,
    errorCode: record.errorCode,
    errorMessage: record.errorMessage,
    retryable: record.retryable,
    createdAt: record.createdAt.toISOString(),
    finishedAt: record.finishedAt ? record.finishedAt.toISOString() : null,
  };
}
