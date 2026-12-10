import { describe, expect, it } from 'vitest';
import { resolveLocale, resolveLocalizedValue } from '@/shared/locale.js';

describe('resolveLocale', () => {
  it.each([
    { label: 'missing header', header: undefined, expected: 'en' },
    { label: 'empty header', header: '', expected: 'en' },
    { label: 'English region tag', header: 'en-US,en;q=0.9', expected: 'en' },
    { label: 'Arabic primary tag', header: 'ar', expected: 'ar' },
    { label: 'Arabic region tag', header: 'ar-EG,en-US;q=0.8', expected: 'ar' },
    {
      label: 'q-value preference selects Arabic over English',
      header: 'en;q=0.5, ar;q=0.9',
      expected: 'ar',
    },
    { label: 'ignores q=0 disallowed Arabic tag', header: 'ar;q=0, en;q=0.5', expected: 'en' },
    { label: 'rejects out-of-range q=1.5 value', header: 'ar;q=1.5, en;q=0.5', expected: 'en' },
    {
      label: 'rejects non-numeric q=invalid value',
      header: 'ar;q=invalid, en;q=0.5',
      expected: 'en',
    },
    {
      label: 'rejects over-precision q=0.0000 value',
      header: 'ar;q=0.0000, en;q=0.5',
      expected: 'en',
    },
    {
      label: 'skips unsupported languages to find Arabic',
      header: 'fr-FR,de;q=0.9,ar-SA;q=0.7',
      expected: 'ar',
    },
    {
      label: 'falls back to en when only unsupported languages present',
      header: 'fr-FR,de;q=0.8',
      expected: 'en',
    },
    {
      label: 'preserves header order on equal q-values',
      header: 'ar;q=0.8, en;q=0.8',
      expected: 'ar',
    },
  ])('$label -> $expected', ({ header, expected }) => {
    expect(resolveLocale(header)).toBe(expected);
  });
});

describe('resolveLocalizedValue', () => {
  it('returns the entry matching the resolved supported locale', () => {
    const labels = { en: 'Retrieve Order', ar: 'استرجاع الطلب' } as const;

    expect(resolveLocalizedValue(labels, 'ar')).toBe('استرجاع الطلب');
    expect(resolveLocalizedValue(labels, 'en')).toBe('Retrieve Order');
  });
});
