import type { Request, Response } from 'express';
import { getAuthUser } from '../../middleware/authenticate.js';
import { getValidated } from '../../middleware/validate.js';
import { resolveLocale } from '../../shared/locale.js';
import type { WorkspaceParamsInput } from '../workspaces/workspaces.schemas.js';
import type {
  ActionParamsInput,
  ListWorkspaceActionsQueryInput,
  SetActionAvailabilityInput,
} from './actions.schemas.js';
import {
  getWorkspaceAction,
  listWorkspaceActions,
  setWorkspaceActionAvailability,
} from './actions.service.js';

export async function listWorkspaceActionsHandler(req: Request, res: Response): Promise<void> {
  const { userId } = getAuthUser(res);
  const { params, query } = getValidated<
    unknown,
    ListWorkspaceActionsQueryInput,
    WorkspaceParamsInput
  >(res);
  const locale = resolveLocale(req.header('accept-language'));

  const result = await listWorkspaceActions({
    userId,
    workspaceId: params.workspaceId,
    locale,
    page: query.page,
    limit: query.limit,
    search: query.search,
    integrationKey: query.integration_key,
    category: query.category,
    availability: query.availability,
    sideEffect: query.side_effect,
  });

  res.status(200).json(result);
}

export async function getWorkspaceActionHandler(req: Request, res: Response): Promise<void> {
  const { userId } = getAuthUser(res);
  const { params } = getValidated<unknown, unknown, ActionParamsInput>(res);
  const locale = resolveLocale(req.header('accept-language'));

  const action = await getWorkspaceAction({
    userId,
    workspaceId: params.workspaceId,
    toolKey: params.toolKey,
    locale,
  });

  res.status(200).json({ data: action });
}

export async function setWorkspaceActionAvailabilityHandler(
  req: Request,
  res: Response,
): Promise<void> {
  const { userId } = getAuthUser(res);
  const { params, body } = getValidated<SetActionAvailabilityInput, unknown, ActionParamsInput>(
    res,
  );
  const locale = resolveLocale(req.header('accept-language'));

  const updated = await setWorkspaceActionAvailability({
    userId,
    workspaceId: params.workspaceId,
    toolKey: params.toolKey,
    enabled: body.enabled,
    locale,
  });

  res.status(200).json({ data: updated });
}
