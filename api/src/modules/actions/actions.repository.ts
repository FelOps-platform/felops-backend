import { and, asc, count, eq } from 'drizzle-orm';
import { getDb } from '../../config/db.js';
import type { DbExecutor } from '../../config/db.js';
import { agents, agentsActions } from '../../database/agents.js';
import { workspaceActionSettings } from '../../database/integrations.js';

export type WorkspaceActionSettingRecord = Pick<
  typeof workspaceActionSettings.$inferSelect,
  'toolKey' | 'enabled'
>;

export interface ActionAssignedAgentCountRecord {
  toolKey: string;
  assignedAgentsCount: number;
}

export type ActionAssignedAgentRecord = Pick<typeof agents.$inferSelect, 'id' | 'name'> &
  Pick<typeof agentsActions.$inferSelect, 'requiresApproval'>;

export async function listAllWorkspaceActionSettings(
  workspaceId: number,
  tx: DbExecutor = getDb(),
): Promise<WorkspaceActionSettingRecord[]> {
  return tx
    .select({
      toolKey: workspaceActionSettings.toolKey,
      enabled: workspaceActionSettings.enabled,
    })
    .from(workspaceActionSettings)
    .where(eq(workspaceActionSettings.workspaceId, workspaceId));
}

export async function findWorkspaceActionSetting(
  input: { workspaceId: number; toolKey: string },
  tx: DbExecutor = getDb(),
): Promise<WorkspaceActionSettingRecord | null> {
  const [row] = await tx
    .select({
      toolKey: workspaceActionSettings.toolKey,
      enabled: workspaceActionSettings.enabled,
    })
    .from(workspaceActionSettings)
    .where(
      and(
        eq(workspaceActionSettings.workspaceId, input.workspaceId),
        eq(workspaceActionSettings.toolKey, input.toolKey),
      ),
    )
    .limit(1);

  return row ?? null;
}

export async function upsertWorkspaceActionDisabled(
  input: { workspaceId: number; toolKey: string; updatedBy: number },
  tx: DbExecutor = getDb(),
): Promise<void> {
  const now = new Date();
  await tx
    .insert(workspaceActionSettings)
    .values({
      workspaceId: input.workspaceId,
      toolKey: input.toolKey,
      enabled: false,
      updatedBy: input.updatedBy,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [workspaceActionSettings.workspaceId, workspaceActionSettings.toolKey],
      set: {
        enabled: false,
        updatedBy: input.updatedBy,
        updatedAt: now,
      },
    });
}

export async function deleteWorkspaceActionSetting(
  input: { workspaceId: number; toolKey: string },
  tx: DbExecutor = getDb(),
): Promise<void> {
  await tx
    .delete(workspaceActionSettings)
    .where(
      and(
        eq(workspaceActionSettings.workspaceId, input.workspaceId),
        eq(workspaceActionSettings.toolKey, input.toolKey),
      ),
    );
}

export async function countAssignedAgentsByToolKey(
  workspaceId: number,
  tx: DbExecutor = getDb(),
): Promise<ActionAssignedAgentCountRecord[]> {
  const rows = await tx
    .select({
      toolKey: agentsActions.toolKey,
      assignedAgentsCount: count(agentsActions.agentId),
    })
    .from(agentsActions)
    .innerJoin(agents, eq(agents.id, agentsActions.agentId))
    .where(eq(agents.workspaceId, workspaceId))
    .groupBy(agentsActions.toolKey);

  return rows.map((row) => ({
    toolKey: row.toolKey,
    assignedAgentsCount: Number(row.assignedAgentsCount),
  }));
}

export async function listAssignedAgentsForAction(
  input: { workspaceId: number; toolKey: string },
  tx: DbExecutor = getDb(),
): Promise<ActionAssignedAgentRecord[]> {
  return tx
    .select({
      id: agents.id,
      name: agents.name,
      requiresApproval: agentsActions.requiresApproval,
    })
    .from(agentsActions)
    .innerJoin(agents, eq(agents.id, agentsActions.agentId))
    .where(and(eq(agents.workspaceId, input.workspaceId), eq(agentsActions.toolKey, input.toolKey)))
    .orderBy(asc(agents.name), asc(agents.id));
}
