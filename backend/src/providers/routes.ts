import { Router } from 'express';
import { asyncRoute, ok } from '../http';
import { unauthorized } from '../errors';
import { processWebhook, verifyWebhookSignature } from './webhooks';
import { logExecution } from '../notifications/service';

export const webhooksRouter = Router();

function handler(provider: 'PAYSTACK' | 'FLUTTERWAVE') {
  return asyncRoute(async (req, res) => {
    const rawBody = (req as unknown as { rawBody?: string }).rawBody ?? JSON.stringify(req.body ?? {});
    const valid = verifyWebhookSignature(provider, rawBody, req.headers as Record<string, unknown>);
    if (!valid) await logExecution('WARN', `Invalid ${provider} webhook signature`, { headers: req.headers }, undefined);
    const result = await processWebhook(provider, req.body as Record<string, unknown>, valid);
    if (!valid) throw unauthorized('Invalid webhook signature');
    return ok(res, result);
  });
}

webhooksRouter.post('/paystack', handler('PAYSTACK'));
webhooksRouter.post('/flutterwave', handler('FLUTTERWAVE'));
