import type { SupportedLocale } from '../../shared/locale.js';
import { ACTION_CATALOG_VERSION, resolveActionTranslations } from './action-catalog.js';
import type {
  ActionAvailability,
  ActionCatalogEntry,
  ActionCategory,
  ActionSideEffect,
} from './action-catalog.js';
import type { ActionAssignedAgentRecord } from './actions.repository.js';

export interface WorkspaceActionStatsDto {
  total: number;
  enabled: number;
  disabled: number;
  unavailable: number;
}

export interface WorkspaceActionSummaryDto {
  toolKey: string;
  integrationKey: string;
  name: string;
  shortDescription: string;
  integrationName: string;
  category: ActionCategory;
  sideEffect: ActionSideEffect;
  availability: ActionAvailability;
  assignedAgentsCount: number;
}

export interface ActionAssignedAgentDto {
  id: number;
  name: string;
  requiresApproval: boolean;
}

export interface WorkspaceActionDetailDto {
  toolKey: string;
  integrationKey: string;
  name: string;
  shortDescription: string;
  integrationName: string;
  category: ActionCategory;
  sideEffect: ActionSideEffect;
  availability: ActionAvailability;
  enabled: boolean;
  catalogVersion: number;
  assignedAgents: ActionAssignedAgentDto[];
}

export interface WorkspaceActionAvailabilityDto {
  toolKey: string;
  integrationKey: string;
  name: string;
  shortDescription: string;
  integrationName: string;
  category: ActionCategory;
  sideEffect: ActionSideEffect;
  availability: ActionAvailability;
  enabled: boolean;
}

export function toWorkspaceActionSummaryDto(input: {
  entry: ActionCatalogEntry;
  availability: ActionAvailability;
  assignedAgentsCount: number;
  locale: SupportedLocale;
}): WorkspaceActionSummaryDto {
  return {
    ...toBaseActionDto(input),
    assignedAgentsCount: input.assignedAgentsCount,
  };
}

export function toWorkspaceActionDetailDto(input: {
  entry: ActionCatalogEntry;
  availability: ActionAvailability;
  enabled: boolean;
  assignedAgents: ActionAssignedAgentRecord[];
  locale: SupportedLocale;
}): WorkspaceActionDetailDto {
  return {
    ...toBaseActionDto(input),
    enabled: input.enabled,
    catalogVersion: ACTION_CATALOG_VERSION,
    assignedAgents: input.assignedAgents.map((agent) => ({
      id: agent.id,
      name: agent.name,
      requiresApproval: agent.requiresApproval,
    })),
  };
}

export function toWorkspaceActionAvailabilityDto(input: {
  entry: ActionCatalogEntry;
  availability: ActionAvailability;
  enabled: boolean;
  locale: SupportedLocale;
}): WorkspaceActionAvailabilityDto {
  return {
    ...toBaseActionDto(input),
    enabled: input.enabled,
  };
}

function toBaseActionDto(input: {
  entry: ActionCatalogEntry;
  availability: ActionAvailability;
  locale: SupportedLocale;
}) {
  const translations = resolveActionTranslations(input.entry, input.locale);
  return {
    toolKey: input.entry.toolKey,
    integrationKey: input.entry.integrationKey,
    name: translations.name,
    shortDescription: translations.shortDescription,
    integrationName: input.entry.integrationName,
    category: input.entry.category,
    sideEffect: input.entry.sideEffect,
    availability: input.availability,
  };
}
