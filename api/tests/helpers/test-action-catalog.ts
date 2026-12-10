import { z } from 'zod';
import type {
  ActionCatalogEntry,
  ActionCategory,
  ActionSideEffect,
  ActionTranslations,
  LocalizedActionTranslations,
} from '@/modules/actions/action-catalog.js';

export interface TestActionEntryOverrides {
  toolKey: string;
  integrationKey?: string;
  integrationName?: string;
  category?: ActionCategory;
  sideEffect?: ActionSideEffect;
  translations?: Partial<{ en: Partial<ActionTranslations>; ar: Partial<ActionTranslations> }>;
  llmDescription?: string;
  inputSchema?: z.ZodType<Record<string, unknown>>;
  version?: number;
  deprecated?: boolean;
}

const DEFAULT_TEST_INPUT_SCHEMA: z.ZodType<Record<string, unknown>> = z.strictObject({});

export function makeTestActionEntry(input: TestActionEntryOverrides): ActionCatalogEntry {
  const integrationKey = input.integrationKey ?? input.toolKey.split('__')[0] ?? 'provider';
  const fallbackName = humanizeSlug(extractActionSlug(input.toolKey));
  const integrationName = input.integrationName ?? humanizeSlug(integrationKey);

  const enTranslations: ActionTranslations = {
    name: input.translations?.en?.name ?? fallbackName,
    shortDescription:
      input.translations?.en?.shortDescription ?? `${fallbackName} via ${integrationName}.`,
    effectSummaryTemplate:
      input.translations?.en?.effectSummaryTemplate ?? `${fallbackName} will be executed.`,
  };

  const arTranslations: ActionTranslations = {
    name: input.translations?.ar?.name ?? enTranslations.name,
    shortDescription: input.translations?.ar?.shortDescription ?? enTranslations.shortDescription,
    effectSummaryTemplate:
      input.translations?.ar?.effectSummaryTemplate ?? enTranslations.effectSummaryTemplate,
  };

  const translations: LocalizedActionTranslations = { en: enTranslations, ar: arTranslations };

  return {
    toolKey: input.toolKey,
    integrationKey,
    integrationName,
    category: input.category ?? 'general',
    sideEffect: input.sideEffect ?? 'read',
    translations,
    llmDescription: input.llmDescription ?? `${enTranslations.name} in ${integrationName}.`,
    inputSchema: input.inputSchema ?? DEFAULT_TEST_INPUT_SCHEMA,
    version: input.version ?? 1,
    deprecated: input.deprecated ?? false,
  };
}

function extractActionSlug(toolKey: string): string {
  const separatorIndex = toolKey.indexOf('__');
  return separatorIndex === -1 ? toolKey : toolKey.slice(separatorIndex + 2);
}

function humanizeSlug(slug: string): string {
  return slug
    .split(/[_-]+/)
    .filter(Boolean)
    .map((word) => `${word.slice(0, 1).toUpperCase()}${word.slice(1)}`)
    .join(' ');
}
