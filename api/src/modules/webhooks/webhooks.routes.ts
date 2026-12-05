import { Router } from 'express';
import { authenticateAi } from '../../middleware/authenticate-ai.js';
import { validate } from '../../middleware/validate.js';
import { receiveAiWebhookHandler } from './webhooks.controller.js';
import { aiWebhookRequestSchema } from './webhooks.schemas.js';

export const aiWebhooksRouter = Router();

aiWebhooksRouter.use(authenticateAi);
aiWebhooksRouter.post('/', validate({ body: aiWebhookRequestSchema }), receiveAiWebhookHandler);
