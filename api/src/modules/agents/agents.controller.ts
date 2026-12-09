import type { Request, Response } from 'express';
import { getAuthUser } from '../../middleware/authenticate.js';
import { getValidated } from '../../middleware/validate.js';
import { resolveLocale } from '../../shared/locale.js';
import type { WorkspaceParamsInput } from '../workspaces/workspaces.schemas.js';
import type {
  AgentParamsInput,
  CheckAgentNameAvailabilityQueryInput,
  CreateAgentInput,
  ListAgentsQueryInput,
  ReplaceAgentActionsInput,
  ReplaceAgentKnowledgeInput,
  UpdateAgentInput,
} from './agents.schemas.js';
import {
  checkAgentNameAvailability,
  createAgent,
  deleteAgent,
  getAgent,
  listAgents,
  updateAgent,
} from './agents.service.js';
import {
  replaceAgentActions,
  replaceAgentKnowledge,
} from './services/agent-assignments.service.js';

export async function listAgentsHandler(_req: Request, res: Response): Promise<void> {
  const { userId } = getAuthUser(res);
  const { params, query } = getValidated<unknown, ListAgentsQueryInput, WorkspaceParamsInput>(res);
  const result = await listAgents({
    userId,
    workspaceId: params.workspaceId,
    page: query.page,
    limit: query.limit,
    search: query.search,
  });
  res.status(200).json(result);
}

export async function checkAgentNameAvailabilityHandler(
  _req: Request,
  res: Response,
): Promise<void> {
  const { userId } = getAuthUser(res);
  const { params, query } = getValidated<
    unknown,
    CheckAgentNameAvailabilityQueryInput,
    WorkspaceParamsInput
  >(res);
  const result = await checkAgentNameAvailability({
    userId,
    workspaceId: params.workspaceId,
    name: query.name,
    excludeAgentId: query.exclude_agent_id,
  });
  res.status(200).json({ data: result });
}

export async function createAgentHandler(req: Request, res: Response): Promise<void> {
  const { userId } = getAuthUser(res);
  const { params, body } = getValidated<CreateAgentInput, unknown, WorkspaceParamsInput>(res);
  const agent = await createAgent({
    userId,
    workspaceId: params.workspaceId,
    name: body.name,
    instructions: body.instructions,
    actions: body.actions,
    sourceIds: body.sourceIds,
    locale: resolveLocale(req.header('accept-language')),
  });
  res.status(201).json({ data: agent });
}

export async function getAgentByIdHandler(req: Request, res: Response): Promise<void> {
  const { userId } = getAuthUser(res);
  const { params } = getValidated<unknown, unknown, AgentParamsInput>(res);
  const agent = await getAgent({
    userId,
    workspaceId: params.workspaceId,
    agentId: params.agentId,
    locale: resolveLocale(req.header('accept-language')),
  });
  res.status(200).json({ data: agent });
}

export async function updateAgentHandler(_req: Request, res: Response): Promise<void> {
  const { userId } = getAuthUser(res);
  const { params, body } = getValidated<UpdateAgentInput, unknown, AgentParamsInput>(res);
  await updateAgent({
    userId,
    workspaceId: params.workspaceId,
    agentId: params.agentId,
    name: body.name,
    instructions: body.instructions,
  });
  res.status(204).send();
}

export async function replaceAgentActionsHandler(req: Request, res: Response): Promise<void> {
  const { userId } = getAuthUser(res);
  const { params, body } = getValidated<ReplaceAgentActionsInput, unknown, AgentParamsInput>(res);
  const assignedActions = await replaceAgentActions({
    userId,
    workspaceId: params.workspaceId,
    agentId: params.agentId,
    actions: body.actions,
    locale: resolveLocale(req.header('accept-language')),
  });
  res.status(200).json({ data: assignedActions });
}

export async function replaceAgentKnowledgeHandler(_req: Request, res: Response): Promise<void> {
  const { userId } = getAuthUser(res);
  const { params, body } = getValidated<ReplaceAgentKnowledgeInput, unknown, AgentParamsInput>(res);
  const assignedSources = await replaceAgentKnowledge({
    userId,
    workspaceId: params.workspaceId,
    agentId: params.agentId,
    sourceIds: body.sourceIds,
  });
  res.status(200).json({ data: assignedSources });
}

export async function deleteAgentHandler(_req: Request, res: Response): Promise<void> {
  const { userId } = getAuthUser(res);
  const { params } = getValidated<unknown, unknown, AgentParamsInput>(res);
  await deleteAgent({
    userId,
    workspaceId: params.workspaceId,
    agentId: params.agentId,
  });
  res.status(204).send();
}
