import type { z } from 'zod';
import { DEFAULT_LOCALE, resolveLocalizedValue } from '../../shared/locale.js';
import type { LocalizedRecord, SupportedLocale } from '../../shared/locale.js';
import type { ACTION_CATEGORY_VALUES } from './actions.constants.js';

export const ACTION_CATALOG_VERSION = 1;

export type ActionSideEffect = 'read' | 'write';

export type ActionAvailability = 'enabled' | 'disabled' | 'unavailable';

export type ActionCategory = (typeof ACTION_CATEGORY_VALUES)[number];

export interface ActionTranslations {
  readonly name: string;
  readonly shortDescription: string;
  readonly effectSummaryTemplate: string;
}

export type LocalizedActionTranslations = LocalizedRecord<ActionTranslations>;

export interface ActionCatalogEntry {
  readonly toolKey: string;
  readonly integrationKey: string;
  readonly integrationName: string;
  readonly category: ActionCategory;
  readonly sideEffect: ActionSideEffect;
  readonly translations: LocalizedActionTranslations;
  readonly llmDescription: string;
  readonly inputSchema: z.ZodType<Record<string, unknown>>;
  readonly version: number;
  readonly deprecated: boolean;
}

const DEFAULT_ACTION_CATALOG: readonly ActionCatalogEntry[] = [];

let catalogByToolKey: ReadonlyMap<string, ActionCatalogEntry> =
  buildCatalogMap(DEFAULT_ACTION_CATALOG);

export function getActionCatalog(): ReadonlyMap<string, ActionCatalogEntry> {
  return catalogByToolKey;
}

export function setActionCatalog(entries: readonly ActionCatalogEntry[]): void {
  catalogByToolKey = buildCatalogMap(entries);
}

export function resetActionCatalog(): void {
  catalogByToolKey = buildCatalogMap(DEFAULT_ACTION_CATALOG);
}

export function resolveActionTranslations(
  entry: ActionCatalogEntry,
  locale: SupportedLocale = DEFAULT_LOCALE,
): ActionTranslations {
  return resolveLocalizedValue(entry.translations, locale);
}

export function deriveActionAvailability(input: {
  integrationStatus: 'connected' | 'invalid' | undefined;
  workspaceSettingEnabled: boolean | undefined;
}): ActionAvailability {
  // Connection health takes precedence over workspace disable overrides (ADR-0009).
  if (input.integrationStatus !== 'connected') {
    return 'unavailable';
  }
  if (input.workspaceSettingEnabled === false) {
    return 'disabled';
  }
  return 'enabled';
}

function buildCatalogMap(
  entries: readonly ActionCatalogEntry[],
): ReadonlyMap<string, ActionCatalogEntry> {
  return new Map(entries.map((entry) => [entry.toolKey, entry]));
}
