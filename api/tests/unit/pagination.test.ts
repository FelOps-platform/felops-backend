import { describe, expect, it } from 'vitest';
import { buildPaginationMeta, escapeLikePattern } from '@/shared/pagination.js';

describe('shared pagination helpers', () => {
  it('computes pagination metadata for empty, exact, and partial pages', () => {
    expect(buildPaginationMeta({ page: 1, limit: 20, total: 0 })).toEqual({
      page: 1,
      limit: 20,
      total: 0,
      totalPages: 0,
    });

    expect(buildPaginationMeta({ page: 1, limit: 20, total: 40 })).toEqual({
      page: 1,
      limit: 20,
      total: 40,
      totalPages: 2,
    });

    expect(buildPaginationMeta({ page: 2, limit: 20, total: 41 })).toEqual({
      page: 2,
      limit: 20,
      total: 41,
      totalPages: 3,
    });
  });

  it('escapes PostgreSQL LIKE wildcards and backslashes', () => {
    expect(escapeLikePattern('100%_done\\now')).toBe('100\\%\\_done\\\\now');
    expect(escapeLikePattern('Company Policies')).toBe('Company Policies');
  });
});
