import type { KNOWLEDGE_AVAILABILITIES, KNOWLEDGE_SOURCE_TYPES } from './knowledge.constants.js';
import type {
  AssignedAgentRecord,
  KnowledgeSourceRecord,
  KnowledgeSourceWithAgentCount,
} from './knowledge.repository.js';

export type KnowledgeSourceType = (typeof KNOWLEDGE_SOURCE_TYPES)[number];
export type KnowledgeSourceAvailability = (typeof KNOWLEDGE_AVAILABILITIES)[number];

export interface KnowledgeSourceSummaryDto {
  id: number;
  name: string;
  description: string | null;
  type: KnowledgeSourceType;
  availability: KnowledgeSourceAvailability;
  assignedAgentsCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface KnowledgeAssignedAgentDto {
  id: number;
  name: string;
}

export interface KnowledgeSourceDetailDto extends KnowledgeSourceSummaryDto {
  url: string | null;
  errorMessage: string | null;
  assignedAgents: KnowledgeAssignedAgentDto[];
}

export function resolveKnowledgeSourceType(
  row: Pick<KnowledgeSourceRecord, 'id' | 'sourceType' | 'fileType'>,
): KnowledgeSourceType {
  if (row.sourceType === 'url') {
    return 'url';
  }
  if (row.fileType) {
    return row.fileType;
  }
  throw new Error(`Knowledge source ${row.id} has sourceType 'file' without a fileType.`);
}

export function toKnowledgeSourceSummaryDto(
  row: KnowledgeSourceWithAgentCount,
): KnowledgeSourceSummaryDto {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    type: resolveKnowledgeSourceType(row),
    availability: row.status,
    assignedAgentsCount: row.assignedAgentsCount,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toKnowledgeSourceDetailDto(input: {
  source: KnowledgeSourceRecord;
  assignedAgents: AssignedAgentRecord[];
}): KnowledgeSourceDetailDto {
  return {
    id: input.source.id,
    name: input.source.name,
    description: input.source.description,
    type: resolveKnowledgeSourceType(input.source),
    availability: input.source.status,
    url: input.source.url,
    errorMessage: input.source.errorMessage,
    assignedAgentsCount: input.assignedAgents.length,
    assignedAgents: input.assignedAgents.map((agent) => ({
      id: agent.id,
      name: agent.name,
    })),
    createdAt: input.source.createdAt.toISOString(),
    updatedAt: input.source.updatedAt.toISOString(),
  };
}
