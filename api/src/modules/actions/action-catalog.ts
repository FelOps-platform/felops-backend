export type ActionSideEffect = 'read' | 'write';

export interface ActionCatalogEntry {
  readonly toolKey: string;
  readonly integrationKey: string;
  readonly sideEffect: ActionSideEffect;
  readonly defaultRequiresApproval: boolean;
}

export const ACTION_CATALOG_VERSION = 1;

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

function buildCatalogMap(
  entries: readonly ActionCatalogEntry[],
): ReadonlyMap<string, ActionCatalogEntry> {
  return new Map(entries.map((entry) => [entry.toolKey, entry]));
}
