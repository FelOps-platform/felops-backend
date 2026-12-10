import type { ActionAvailability, ActionSideEffect } from '../actions/action-catalog.js';
import { INSTRUCTION_SUMMARY_MAX_LENGTH } from './agents.constants.js';
import type {
  AgentRecord,
  AgentWithActionCount,
  WorkspaceKnowledgeSourceRecord,
} from './agents.repository.js';

export type AgentActionAvailability = ActionAvailability;
export type AgentKnowledgeSourceType = 'pdf' | 'docx' | 'txt' | 'url';
export type AgentKnowledgeSourceAvailability = 'ready' | 'processing' | 'failed';

export interface AgentAssignedActionDto {
  toolKey: string;
  integrationKey: string | null;
  name: string | null;
  shortDescription: string | null;
  integrationName: string | null;
  sideEffect: ActionSideEffect | null;
  availability: AgentActionAvailability;
  requiresApproval: boolean;
}

export interface AgentAssignedSourceDto {
  id: number;
  name: string;
  description: string | null;
  type: AgentKnowledgeSourceType;
  availability: AgentKnowledgeSourceAvailability;
  createdAt: string;
}

export interface AgentSummaryDto {
  id: number;
  name: string;
  instructionSummary: string;
  assignedActionsCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface AgentDetailDto {
  id: number;
  name: string;
  instructions: string;
  assignedActions: AgentAssignedActionDto[];
  assignedSources: AgentAssignedSourceDto[];
  createdAt: string;
  updatedAt: string;
}

export interface PaginationMetaDto {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export function toAgentSummaryDto(row: AgentWithActionCount): AgentSummaryDto {
  return {
    id: row.id,
    name: row.name,
    instructionSummary: formatInstructionSummary(row.instructions),
    assignedActionsCount: row.assignedActionsCount,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toAgentDetailDto(input: {
  agent: AgentRecord;
  assignedActions: AgentAssignedActionDto[];
  assignedSources: AgentAssignedSourceDto[];
}): AgentDetailDto {
  return {
    id: input.agent.id,
    name: input.agent.name,
    instructions: input.agent.instructions,
    assignedActions: input.assignedActions,
    assignedSources: input.assignedSources,
    createdAt: input.agent.createdAt.toISOString(),
    updatedAt: input.agent.updatedAt.toISOString(),
  };
}

export function toAgentAssignedSourceDto(
  row: WorkspaceKnowledgeSourceRecord,
): AgentAssignedSourceDto {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    type: resolveKnowledgeSourceType(row),
    availability: row.status,
    createdAt: row.createdAt.toISOString(),
  };
}

function resolveKnowledgeSourceType(row: WorkspaceKnowledgeSourceRecord): AgentKnowledgeSourceType {
  if (row.sourceType === 'url') {
    return 'url';
  }
  if (row.fileType) {
    return row.fileType;
  }
  throw new Error(`Knowledge source ${row.id} has sourceType 'file' without a fileType.`);
}

function formatInstructionSummary(instructions: string): string {
  // Count Unicode code points so surrogate-pair characters (e.g. emoji) are never split.
  const chars = Array.from(instructions);
  if (chars.length <= INSTRUCTION_SUMMARY_MAX_LENGTH) {
    return instructions;
  }
  return `${chars.slice(0, INSTRUCTION_SUMMARY_MAX_LENGTH).join('')}...`;
}
