export const SUPPORTED_LOCALES = ['en', 'ar'] as const;

export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];

export const DEFAULT_LOCALE: SupportedLocale = 'en';

export type LocalizedRecord<T> = Readonly<Record<SupportedLocale, T>>;

interface ParsedLanguageTag {
  locale: SupportedLocale;
  quality: number;
  index: number;
}

const SUPPORTED_LOCALE_SET: ReadonlySet<string> = new Set(SUPPORTED_LOCALES);

export function resolveLocale(acceptLanguage?: string | null): SupportedLocale {
  if (!acceptLanguage) {
    return DEFAULT_LOCALE;
  }

  const parsed: ParsedLanguageTag[] = [];
  const parts = acceptLanguage.split(',');

  for (let index = 0; index < parts.length; index += 1) {
    const entry = parseLanguagePart(parts[index] ?? '', index);
    if (entry) {
      parsed.push(entry);
    }
  }

  if (parsed.length === 0) {
    return DEFAULT_LOCALE;
  }

  parsed.sort((a, b) => b.quality - a.quality || a.index - b.index);
  return parsed[0]?.locale ?? DEFAULT_LOCALE;
}

export function resolveLocalizedValue<T>(values: LocalizedRecord<T>, locale: SupportedLocale): T {
  return values[locale];
}

function parseLanguagePart(rawPart: string, index: number): ParsedLanguageTag | null {
  const segments = rawPart
    .split(';')
    .map((segment) => segment.trim())
    .filter(Boolean);
  const rawTag = segments[0]?.toLowerCase();
  if (!rawTag || rawTag === '*') {
    return null;
  }

  const primarySubtag = rawTag.split('-')[0] ?? '';
  if (!SUPPORTED_LOCALE_SET.has(primarySubtag)) {
    return null;
  }

  const quality = parseQuality(segments.slice(1));
  if (quality <= 0) {
    return null;
  }

  return {
    locale: primarySubtag as SupportedLocale,
    quality,
    index,
  };
}

function parseQuality(params: string[]): number {
  for (const param of params) {
    if (!/^q=/i.test(param)) {
      continue;
    }
    const match = /^q=(0(?:\.\d{1,3})?|1(?:\.0{1,3})?)$/i.exec(param);
    if (!match?.[1]) {
      return 0;
    }
    return Number(match[1]);
  }
  return 1;
}
