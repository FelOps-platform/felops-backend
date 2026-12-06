import { and, asc, count, desc, eq, ilike, inArray, ne } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { getDb } from '../../config/db.js';
import type { DbExecutor } from '../../config/db.js';
import { agents, agentsActions } from '../../database/agents.js';
import { workspaceActionSettings, workspacesIntegrations } from '../../database/integrations.js';
import { agentsKnowledgeSources, knowledgeSources } from '../../database/knowledge.js';

export type AgentRecord = typeof agents.$inferSelect;
export type AgentWithActionCount = AgentRecord & { assignedActionsCount: number };
export type AgentActionGrantRecord = typeof agentsActions.$inferSelect;
export type WorkspaceKnowledgeSourceRecord = Pick<
  typeof knowledgeSources.$inferSelect,
  'id' | 'name' | 'description' | 'sourceType' | 'fileType' | 'status' | 'createdAt'
>;
export type WorkspaceIntegrationStatusRecord = Pick<
  typeof workspacesIntegrations.$inferSelect,
  'integrationKey' | 'status'
>;
export type WorkspaceActionSettingRecord = Pick<
  typeof workspaceActionSettings.$inferSelect,
  'toolKey' | 'enabled'
>;

const agentWithActionCountSelect = {
  id: agents.id,
  workspaceId: agents.workspaceId,
  name: agents.name,
  instructions: agents.instructions,
  createdAt: agents.createdAt,
  updatedAt: agents.updatedAt,
  assignedActionsCount: count(agentsActions.toolKey),
};

const knowledgeSourceSelect = {
  id: knowledgeSources.id,
  name: knowledgeSources.name,
  description: knowledgeSources.description,
  sourceType: knowledgeSources.sourceType,
  fileType: knowledgeSources.fileType,
  status: knowledgeSources.status,
  createdAt: knowledgeSources.createdAt,
};

export async function countAgentsByWorkspace(
  input: { workspaceId: number; search: string },
  tx: DbExecutor = getDb(),
): Promise<number> {
  const [row] = await tx
    .select({ total: count(agents.id) })
    .from(agents)
    .where(buildWorkspaceAgentsFilter(input));

  return Number(row?.total ?? 0);
}

export async function listAgentsByWorkspace(
  input: { workspaceId: number; search: string; limit: number; offset: number },
  tx: DbExecutor = getDb(),
): Promise<AgentWithActionCount[]> {
  const rows = await tx
    .select(agentWithActionCountSelect)
    .from(agents)
    .leftJoin(agentsActions, eq(agentsActions.agentId, agents.id))
    .where(buildWorkspaceAgentsFilter({ workspaceId: input.workspaceId, search: input.search }))
    .groupBy(agents.id)
    .orderBy(desc(agents.createdAt), desc(agents.id))
    .limit(input.limit)
    .offset(input.offset);

  return rows.map((row) => ({
    ...row,
    assignedActionsCount: Number(row.assignedActionsCount),
  }));
}

export async function findAgentById(
  input: { workspaceId: number; agentId: number },
  tx: DbExecutor = getDb(),
): Promise<AgentRecord | null> {
  const [row] = await tx
    .select()
    .from(agents)
    .where(and(eq(agents.id, input.agentId), eq(agents.workspaceId, input.workspaceId)))
    .limit(1);

  return row ?? null;
}

export async function existsAgentWithName(
  input: { workspaceId: number; name: string; excludeAgentId?: number },
  tx: DbExecutor = getDb(),
): Promise<boolean> {
  const conditions = [eq(agents.workspaceId, input.workspaceId), eq(agents.name, input.name)];
  if (input.excludeAgentId !== undefined) {
    conditions.push(ne(agents.id, input.excludeAgentId));
  }

  const rows = await tx
    .select({ id: agents.id })
    .from(agents)
    .where(and(...conditions))
    .limit(1);

  return rows.length > 0;
}

export async function lockAgentById(
  input: { workspaceId: number; agentId: number },
  tx: DbExecutor = getDb(),
): Promise<boolean> {
  const rows = await tx
    .select({ id: agents.id })
    .from(agents)
    .where(and(eq(agents.id, input.agentId), eq(agents.workspaceId, input.workspaceId)))
    .for('update');

  return rows.length > 0;
}

export async function insertAgent(
  input: { workspaceId: number; name: string; instructions: string },
  tx: DbExecutor = getDb(),
): Promise<AgentRecord> {
  const [row] = await tx
    .insert(agents)
    .values({
      workspaceId: input.workspaceId,
      name: input.name,
      instructions: input.instructions,
    })
    .returning();

  return row;
}

export async function updateAgentById(
  input: { workspaceId: number; agentId: number; name?: string; instructions?: string },
  tx: DbExecutor = getDb(),
): Promise<boolean> {
  const updates: Partial<Pick<AgentRecord, 'name' | 'instructions' | 'updatedAt'>> = {
    updatedAt: new Date(),
  };
  if (input.name !== undefined) {
    updates.name = input.name;
  }
  if (input.instructions !== undefined) {
    updates.instructions = input.instructions;
  }

  const rows = await tx
    .update(agents)
    .set(updates)
    .where(and(eq(agents.id, input.agentId), eq(agents.workspaceId, input.workspaceId)))
    .returning({ id: agents.id });

  return rows.length > 0;
}

export async function deleteAgentById(
  input: { workspaceId: number; agentId: number },
  tx: DbExecutor = getDb(),
): Promise<boolean> {
  const rows = await tx
    .delete(agents)
    .where(and(eq(agents.id, input.agentId), eq(agents.workspaceId, input.workspaceId)))
    .returning({ id: agents.id });

  return rows.length > 0;
}

export async function listAgentActionGrants(
  agentId: number,
  tx: DbExecutor = getDb(),
): Promise<AgentActionGrantRecord[]> {
  return tx
    .select()
    .from(agentsActions)
    .where(eq(agentsActions.agentId, agentId))
    .orderBy(asc(agentsActions.toolKey));
}

export async function insertAgentActionGrants(
  input: { agentId: number; grants: Array<{ toolKey: string; requiresApproval: boolean }> },
  tx: DbExecutor = getDb(),
): Promise<void> {
  if (input.grants.length === 0) {
    return;
  }
  await tx.insert(agentsActions).values(
    input.grants.map((grant) => ({
      agentId: input.agentId,
      toolKey: grant.toolKey,
      requiresApproval: grant.requiresApproval,
    })),
  );
}

export async function updateAgentActionGrantApprovals(
  input: { agentId: number; grants: Array<{ toolKey: string; requiresApproval: boolean }> },
  tx: DbExecutor = getDb(),
): Promise<void> {
  const enableKeys = input.grants
    .filter((grant) => grant.requiresApproval)
    .map((grant) => grant.toolKey);
  const disableKeys = input.grants
    .filter((grant) => !grant.requiresApproval)
    .map((grant) => grant.toolKey);

  if (enableKeys.length > 0) {
    await tx
      .update(agentsActions)
      .set({ requiresApproval: true })
      .where(
        and(eq(agentsActions.agentId, input.agentId), inArray(agentsActions.toolKey, enableKeys)),
      );
  }

  if (disableKeys.length > 0) {
    await tx
      .update(agentsActions)
      .set({ requiresApproval: false })
      .where(
        and(eq(agentsActions.agentId, input.agentId), inArray(agentsActions.toolKey, disableKeys)),
      );
  }
}

export async function deleteAgentActionGrants(
  input: { agentId: number; toolKeys: string[] },
  tx: DbExecutor = getDb(),
): Promise<void> {
  if (input.toolKeys.length === 0) {
    return;
  }
  await tx
    .delete(agentsActions)
    .where(
      and(eq(agentsActions.agentId, input.agentId), inArray(agentsActions.toolKey, input.toolKeys)),
    );
}

export async function listWorkspaceIntegrationStatuses(
  input: { workspaceId: number; integrationKeys: string[] },
  tx: DbExecutor = getDb(),
): Promise<WorkspaceIntegrationStatusRecord[]> {
  if (input.integrationKeys.length === 0) {
    return [];
  }
  return tx
    .select({
      integrationKey: workspacesIntegrations.integrationKey,
      status: workspacesIntegrations.status,
    })
    .from(workspacesIntegrations)
    .where(
      and(
        eq(workspacesIntegrations.workspaceId, input.workspaceId),
        inArray(workspacesIntegrations.integrationKey, input.integrationKeys),
      ),
    );
}

export async function listWorkspaceActionSettings(
  input: { workspaceId: number; toolKeys: string[] },
  tx: DbExecutor = getDb(),
): Promise<WorkspaceActionSettingRecord[]> {
  if (input.toolKeys.length === 0) {
    return [];
  }
  return tx
    .select({
      toolKey: workspaceActionSettings.toolKey,
      enabled: workspaceActionSettings.enabled,
    })
    .from(workspaceActionSettings)
    .where(
      and(
        eq(workspaceActionSettings.workspaceId, input.workspaceId),
        inArray(workspaceActionSettings.toolKey, input.toolKeys),
      ),
    );
}

export async function listAgentKnowledgeSources(
  input: { workspaceId: number; agentId: number },
  tx: DbExecutor = getDb(),
): Promise<WorkspaceKnowledgeSourceRecord[]> {
  return tx
    .select(knowledgeSourceSelect)
    .from(agentsKnowledgeSources)
    .innerJoin(knowledgeSources, eq(knowledgeSources.id, agentsKnowledgeSources.sourceId))
    .where(
      and(
        eq(agentsKnowledgeSources.agentId, input.agentId),
        eq(knowledgeSources.workspaceId, input.workspaceId),
      ),
    )
    .orderBy(desc(knowledgeSources.createdAt), desc(knowledgeSources.id));
}

export async function findWorkspaceKnowledgeSourcesByIds(
  input: { workspaceId: number; sourceIds: number[] },
  tx: DbExecutor = getDb(),
): Promise<WorkspaceKnowledgeSourceRecord[]> {
  if (input.sourceIds.length === 0) {
    return [];
  }
  return tx
    .select(knowledgeSourceSelect)
    .from(knowledgeSources)
    .where(
      and(
        eq(knowledgeSources.workspaceId, input.workspaceId),
        inArray(knowledgeSources.id, input.sourceIds),
      ),
    );
}

export async function insertAgentKnowledgeSources(
  input: { agentId: number; sourceIds: number[] },
  tx: DbExecutor = getDb(),
): Promise<void> {
  if (input.sourceIds.length === 0) {
    return;
  }
  await tx.insert(agentsKnowledgeSources).values(
    input.sourceIds.map((sourceId) => ({
      agentId: input.agentId,
      sourceId,
    })),
  );
}

export async function deleteAgentKnowledgeSources(
  input: { agentId: number; sourceIds: number[] },
  tx: DbExecutor = getDb(),
): Promise<void> {
  if (input.sourceIds.length === 0) {
    return;
  }
  await tx
    .delete(agentsKnowledgeSources)
    .where(
      and(
        eq(agentsKnowledgeSources.agentId, input.agentId),
        inArray(agentsKnowledgeSources.sourceId, input.sourceIds),
      ),
    );
}

function buildWorkspaceAgentsFilter(input: {
  workspaceId: number;
  search: string;
}): SQL | undefined {
  const workspaceFilter = eq(agents.workspaceId, input.workspaceId);
  if (!input.search) {
    return workspaceFilter;
  }
  return and(workspaceFilter, ilike(agents.name, `%${escapeIlikePattern(input.search)}%`));
}

function escapeIlikePattern(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_');
}
