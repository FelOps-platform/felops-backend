import { getDb } from '../../../config/db.js';
import type { DbExecutor } from '../../../config/db.js';
import { NotFoundError } from '../../../errors/app-error.js';
import type {
  AiAgentConfig,
  AiAgentConfigTool,
} from '../../../infra/ai-service/ai-service-http.js';
import { ACTION_CATALOG_VERSION } from '../../actions/action-catalog.js';
import { AGENT_RESOURCE_NAME, DEFAULT_AGENT_CONFIG_INSTRUCTIONS } from '../agents.constants.js';
import { findAgentById, listAgentKnowledgeSources } from '../agents.repository.js';
import { loadAgentAssignedActions } from './agent-assignments.service.js';

export type { AiAgentConfig, AiAgentConfigTool };

export async function buildAgentConfig(
  input: { workspaceId: number; agentId: number },
  tx: DbExecutor = getDb(),
): Promise<AiAgentConfig> {
  const [agent, assignedActions, sources] = await Promise.all([
    findAgentById(input, tx),
    loadAgentAssignedActions(input, tx),
    listAgentKnowledgeSources(input, tx),
  ]);

  if (!agent) {
    throw new NotFoundError('Agent not found', 'NOT_FOUND', [{ resource: AGENT_RESOURCE_NAME }]);
  }

  return {
    catalog_version: ACTION_CATALOG_VERSION,
    name: agent.name,
    instructions: {
      role: agent.instructions,
      ...DEFAULT_AGENT_CONFIG_INSTRUCTIONS,
    },
    tools: assignedActions
      .filter((action) => action.availability === 'enabled')
      .map((action) => ({
        tool_key: action.toolKey,
        requires_approval: action.requiresApproval,
      })),
    knowledge_source_ids: sources
      .filter((source) => source.status === 'ready')
      .map((source) => source.id)
      .sort((a, b) => a - b),
  };
}
