import { ACTION_CATALOG_VERSION, getActionCatalog } from '../actions/action-catalog.js';
import type { ActionCatalogEntry } from '../actions/action-catalog.js';
import { toInternalCatalogToolDto } from './internal.mapper.js';
import type { InternalCatalogResponseDto } from './internal.mapper.js';

export function getInternalCatalog(input: {
  includeDeprecated: boolean;
}): InternalCatalogResponseDto {
  const entries = [...getActionCatalog().values()]
    .filter((entry) => input.includeDeprecated || !entry.deprecated)
    .sort(compareCatalogEntries);

  return {
    catalog_version: ACTION_CATALOG_VERSION,
    tools: entries.map(toInternalCatalogToolDto),
  };
}

function compareCatalogEntries(a: ActionCatalogEntry, b: ActionCatalogEntry): number {
  if (a.integrationKey !== b.integrationKey) {
    return a.integrationKey < b.integrationKey ? -1 : 1;
  }
  if (a.toolKey !== b.toolKey) {
    return a.toolKey < b.toolKey ? -1 : 1;
  }
  return 0;
}
