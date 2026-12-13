import { resolveLocalizedValue } from '../../shared/locale.js';
import type { LocalizedRecord, SupportedLocale } from '../../shared/locale.js';
import { resolveActionTranslations } from '../actions/action-catalog.js';
import type { ActionCatalogEntry } from '../actions/action-catalog.js';
import { MAX_EFFECT_SUMMARY_LENGTH } from './approvals.constants.js';
import type { ApprovalRecord, ApprovalWithDeciderRecord } from './approvals.repository.js';

export interface ApprovalDeciderDto {
  id: number;
  name: string;
}

export interface ApprovalDto {
  id: string;
  agentId: number;
  conversationId: number;
  toolKey: string;
  actionName: string | null;
  integrationKey: string;
  integrationName: string | null;
  params: Record<string, unknown>;
  effectSummary: string;
  status: ApprovalRecord['status'];
  decidedBy: ApprovalDeciderDto | null;
  note: string | null;
  requestedAt: string;
  decidedAt: string | null;
}

const PLACEHOLDER_REGEX = /\{\{\s*([^{}\s]+)\s*\}\}|\{\s*([^{}\s]+)\s*\}/g;

export function renderEffectSummarySnapshot(input: {
  entry: ActionCatalogEntry | undefined;
  params: Record<string, unknown>;
  fallbackSummary?: string | null;
  toolKey: string;
}): LocalizedRecord<string> {
  if (!input.entry) {
    const fallback = (input.fallbackSummary?.trim() || input.toolKey).slice(
      0,
      MAX_EFFECT_SUMMARY_LENGTH,
    );
    return { en: fallback, ar: fallback };
  }

  return {
    en: renderEffectSummaryTemplate(
      input.entry.translations.en.effectSummaryTemplate,
      input.params,
    ),
    ar: renderEffectSummaryTemplate(
      input.entry.translations.ar.effectSummaryTemplate,
      input.params,
    ),
  };
}

export function toApprovalDto(input: {
  record: ApprovalWithDeciderRecord;
  entry: ActionCatalogEntry | undefined;
  locale: SupportedLocale;
}): ApprovalDto {
  const { record, entry, locale } = input;
  return {
    id: record.id,
    agentId: record.agentId,
    conversationId: record.conversationId,
    toolKey: record.toolKey,
    actionName: entry ? resolveActionTranslations(entry, locale).name : null,
    integrationKey: record.integrationKey,
    integrationName: entry?.integrationName ?? null,
    params: record.params,
    effectSummary: resolveLocalizedValue(record.effectSummary, locale),
    status: record.status,
    decidedBy:
      record.decidedBy !== null && record.decidedByName !== null
        ? { id: record.decidedBy, name: record.decidedByName }
        : null,
    note: record.note,
    requestedAt: record.requestedAt.toISOString(),
    decidedAt: record.decidedAt ? record.decidedAt.toISOString() : null,
  };
}

function renderEffectSummaryTemplate(template: string, params: Record<string, unknown>): string {
  const rendered = template.replace(
    PLACEHOLDER_REGEX,
    (match, doubleKey: string | undefined, singleKey: string | undefined) => {
      const key = doubleKey ?? singleKey;
      if (!key || !Object.hasOwn(params, key)) {
        return match;
      }
      const formatted = formatPlaceholderValue(params[key]);
      return formatted ?? match;
    },
  );
  return rendered.slice(0, MAX_EFFECT_SUMMARY_LENGTH);
}

function formatPlaceholderValue(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (typeof value === 'object') {
    return JSON.stringify(value);
  }
  return null;
}
