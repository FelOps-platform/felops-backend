import type { Request, Response } from 'express';
import { getValidated } from '../../middleware/validate.js';
import type { AiWebhookEvent } from './webhooks.schemas.js';
import { handleAiWebhookEvent } from './webhooks.service.js';

export async function receiveAiWebhookHandler(_req: Request, res: Response): Promise<void> {
  const { body } = getValidated<AiWebhookEvent>(res);
  await handleAiWebhookEvent(body);
  res.status(204).send();
}
