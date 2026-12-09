import { getDb } from '../../config/db.js';
import type { DbExecutor } from '../../config/db.js';
import { ConflictError, NotFoundError } from '../../errors/app-error.js';
import type { SupportedLocale } from '../../shared/locale.js';
import { buildPaginationMeta } from '../../shared/pagination.js';
import type { PaginationMeta } from '../../shared/pagination.js';
import {
  findWorkspaceConnectionStatus,
  listWorkspaceConnections,
  lockWorkspaceConnectionStatus,
} from '../integrations/provider-registry.js';
import { assertOwnedWorkspace } from '../workspaces/workspaces.service.js';
import {
  ACTION_CATALOG_VERSION,
  deriveActionAvailability,
  getActionCatalog,
  resolveActionTranslations,
} from './action-catalog.js';
import type {
  ActionAvailability,
  ActionCatalogEntry,
  ActionCategory,
  ActionSideEffect,
} from './action-catalog.js';
import { ACTION_ERROR_CODES, ACTION_RESOURCE_NAME } from './actions.constants.js';
import {
  toWorkspaceActionAvailabilityDto,
  toWorkspaceActionDetailDto,
  toWorkspaceActionSummaryDto,
} from './actions.mapper.js';
import type {
  WorkspaceActionAvailabilityDto,
  WorkspaceActionDetailDto,
  WorkspaceActionStatsDto,
  WorkspaceActionSummaryDto,
} from './actions.mapper.js';
import {
  countAssignedAgentsByToolKey,
  deleteWorkspaceActionSetting,
  findWorkspaceActionSetting,
  listAllWorkspaceActionSettings,
  listAssignedAgentsForAction,
  upsertWorkspaceActionDisabled,
} from './actions.repository.js';

export interface ListWorkspaceActionsResult {
  data: {
    catalogVersion: number;
    stats: WorkspaceActionStatsDto;
    items: WorkspaceActionSummaryDto[];
  };
  meta: PaginationMeta;
}

interface ResolvedWorkspaceAction {
  entry: ActionCatalogEntry;
  availability: ActionAvailability;
  assignedAgentsCount: number;
}

export async function listWorkspaceActions(input: {
  userId: number;
  workspaceId: number;
  locale: SupportedLocale;
  page: number;
  limit: number;
  search: string;
  integrationKey: string;
  category: ActionCategory | '';
  availability: ActionAvailability | '';
  sideEffect: ActionSideEffect | '';
}): Promise<ListWorkspaceActionsResult> {
  await assertOwnedWorkspace({ userId: input.userId, workspaceId: input.workspaceId });

  const [connections, settings, agentCounts] = await Promise.all([
    listWorkspaceConnections(input.workspaceId),
    listAllWorkspaceActionSettings(input.workspaceId),
    countAssignedAgentsByToolKey(input.workspaceId),
  ]);

  const connectionByKey = new Map(connections.map((row) => [row.integrationKey, row.status]));
  const settingByKey = new Map(settings.map((row) => [row.toolKey, row.enabled]));
  const agentCountByKey = new Map(agentCounts.map((row) => [row.toolKey, row.assignedAgentsCount]));

  const connectedActions = collectConnectedWorkspaceActions({
    connectionByKey,
    settingByKey,
    agentCountByKey,
  });

  const stats = computeActionStats(connectedActions);

  const filtered = connectedActions
    .filter((item) => matchesActionFilters({ item, filters: input }))
    .sort(compareWorkspaceActions);

  const meta = buildPaginationMeta({
    page: input.page,
    limit: input.limit,
    total: filtered.length,
  });
  const offset = (input.page - 1) * input.limit;
  const pageItems = filtered.slice(offset, offset + input.limit).map((item) =>
    toWorkspaceActionSummaryDto({
      entry: item.entry,
      availability: item.availability,
      assignedAgentsCount: item.assignedAgentsCount,
      locale: input.locale,
    }),
  );

  return {
    data: {
      catalogVersion: ACTION_CATALOG_VERSION,
      stats,
      items: pageItems,
    },
    meta,
  };
}

export async function getWorkspaceAction(input: {
  userId: number;
  workspaceId: number;
  toolKey: string;
  locale: SupportedLocale;
}): Promise<WorkspaceActionDetailDto> {
  const entry = getActionCatalog().get(input.toolKey);
  if (!entry || entry.deprecated) {
    await assertOwnedWorkspace({ userId: input.userId, workspaceId: input.workspaceId });
    throw createActionNotFoundError();
  }

  const [, connectionStatus, setting, assignedAgents] = await Promise.all([
    assertOwnedWorkspace({ userId: input.userId, workspaceId: input.workspaceId }),
    findWorkspaceConnectionStatus({
      workspaceId: input.workspaceId,
      integrationKey: entry.integrationKey,
    }),
    findWorkspaceActionSetting({ workspaceId: input.workspaceId, toolKey: input.toolKey }),
    listAssignedAgentsForAction({ workspaceId: input.workspaceId, toolKey: input.toolKey }),
  ]);
  if (!connectionStatus) {
    throw createActionNotFoundError();
  }

  const availability = deriveActionAvailability({
    integrationStatus: connectionStatus,
    workspaceSettingEnabled: setting?.enabled,
  });

  return toWorkspaceActionDetailDto({
    entry,
    availability,
    enabled: setting?.enabled ?? true,
    assignedAgents,
    locale: input.locale,
  });
}

export async function setWorkspaceActionAvailability(input: {
  userId: number;
  workspaceId: number;
  toolKey: string;
  enabled: boolean;
  locale: SupportedLocale;
}): Promise<WorkspaceActionAvailabilityDto> {
  return getDb().transaction(async (tx) => {
    await assertOwnedWorkspace({ userId: input.userId, workspaceId: input.workspaceId }, tx);

    // Lock the connection row so a concurrent disconnect cannot leave an orphaned disable override.
    const { entry, connectionStatus } = await requireLockedConnectedWorkspaceAction(
      {
        workspaceId: input.workspaceId,
        toolKey: input.toolKey,
      },
      tx,
    );

    if (connectionStatus !== 'connected') {
      throw new ConflictError(
        'Integration connection must be healthy before changing action availability',
        ACTION_ERROR_CODES.ACTION_UNAVAILABLE,
      );
    }

    // Sparse storage (ADR-0009): persist only disabled overrides; enabling removes the override row.
    if (input.enabled) {
      await deleteWorkspaceActionSetting(
        {
          workspaceId: input.workspaceId,
          toolKey: input.toolKey,
        },
        tx,
      );
    } else {
      await upsertWorkspaceActionDisabled(
        {
          workspaceId: input.workspaceId,
          toolKey: input.toolKey,
          updatedBy: input.userId,
        },
        tx,
      );
    }

    return toWorkspaceActionAvailabilityDto({
      entry,
      availability: input.enabled ? 'enabled' : 'disabled',
      enabled: input.enabled,
      locale: input.locale,
    });
  });
}

async function requireLockedConnectedWorkspaceAction(
  input: {
    workspaceId: number;
    toolKey: string;
  },
  tx: DbExecutor,
): Promise<{ entry: ActionCatalogEntry; connectionStatus: 'connected' | 'invalid' }> {
  const entry = getActionCatalog().get(input.toolKey);
  if (!entry || entry.deprecated) {
    throw createActionNotFoundError();
  }

  const connectionStatus = await lockWorkspaceConnectionStatus(
    {
      workspaceId: input.workspaceId,
      integrationKey: entry.integrationKey,
    },
    tx,
  );
  if (!connectionStatus) {
    throw createActionNotFoundError();
  }

  return { entry, connectionStatus };
}

function collectConnectedWorkspaceActions(input: {
  connectionByKey: ReadonlyMap<string, 'connected' | 'invalid'>;
  settingByKey: ReadonlyMap<string, boolean>;
  agentCountByKey: ReadonlyMap<string, number>;
}): ResolvedWorkspaceAction[] {
  const items: ResolvedWorkspaceAction[] = [];

  for (const entry of getActionCatalog().values()) {
    if (entry.deprecated) {
      continue;
    }
    const integrationStatus = input.connectionByKey.get(entry.integrationKey);
    if (!integrationStatus) {
      continue;
    }

    const availability = deriveActionAvailability({
      integrationStatus,
      workspaceSettingEnabled: input.settingByKey.get(entry.toolKey),
    });

    items.push({
      entry,
      availability,
      assignedAgentsCount: input.agentCountByKey.get(entry.toolKey) ?? 0,
    });
  }

  return items;
}

function computeActionStats(items: readonly ResolvedWorkspaceAction[]): WorkspaceActionStatsDto {
  let enabled = 0;
  let disabled = 0;
  let unavailable = 0;

  for (const item of items) {
    if (item.availability === 'enabled') {
      enabled += 1;
    } else if (item.availability === 'disabled') {
      disabled += 1;
    } else {
      unavailable += 1;
    }
  }

  return {
    total: items.length,
    enabled,
    disabled,
    unavailable,
  };
}

function matchesActionFilters(input: {
  item: ResolvedWorkspaceAction;
  filters: {
    locale: SupportedLocale;
    search: string;
    integrationKey: string;
    category: ActionCategory | '';
    availability: ActionAvailability | '';
    sideEffect: ActionSideEffect | '';
  };
}): boolean {
  const { entry, availability } = input.item;
  const { filters } = input;

  if (filters.integrationKey && entry.integrationKey !== filters.integrationKey) {
    return false;
  }
  if (filters.category && entry.category !== filters.category) {
    return false;
  }
  if (filters.availability && availability !== filters.availability) {
    return false;
  }
  if (filters.sideEffect && entry.sideEffect !== filters.sideEffect) {
    return false;
  }

  if (filters.search) {
    const translations = resolveActionTranslations(entry, filters.locale);
    const query = filters.search.toLowerCase();
    const haystacks = [
      translations.name,
      translations.shortDescription,
      entry.integrationName,
      entry.toolKey,
      entry.integrationKey,
    ];
    if (!haystacks.some((value) => value.toLowerCase().includes(query))) {
      return false;
    }
  }

  return true;
}

function compareWorkspaceActions(a: ResolvedWorkspaceAction, b: ResolvedWorkspaceAction): number {
  if (a.entry.integrationKey !== b.entry.integrationKey) {
    return a.entry.integrationKey < b.entry.integrationKey ? -1 : 1;
  }
  if (a.entry.toolKey !== b.entry.toolKey) {
    return a.entry.toolKey < b.entry.toolKey ? -1 : 1;
  }
  return 0;
}

function createActionNotFoundError(): NotFoundError {
  return new NotFoundError('Action not found', 'NOT_FOUND', [{ resource: ACTION_RESOURCE_NAME }]);
}
