import { Router } from 'express';
import { z } from 'zod';
import { DateTime } from 'luxon';
import { prisma } from '../db';
import { env } from '../config';
import { clock } from '../clock';
import { asyncRoute, ok } from '../http';
import { forbidden } from '../errors';
import { requireAuth, requireRole } from '../auth/middleware';
import { runSchedulerOnce } from '../scheduling/worker';
import { fundWallet, retryEligiblePayments } from '../payments/service';
import { processWebhook } from '../providers/webhooks';
import { toMinor } from '../lib/money';
import { logExecution } from '../notifications/service';
import { assertLedgerBalanced } from '../ledger/service';

export const devRouter = Router();
devRouter.use(requireAuth, requireRole('ADMIN'));

devRouter.use((req, _res, next) => {
  if (env.NODE_ENV === 'production') return next(forbidden('Time travel is disabled in production'));
  next();
});

devRouter.get('/state', asyncRoute(async (_req, res) => ok(res, { ...(await clock.state()), realNow: new Date() })));

devRouter.post(
  '/advance',
  asyncRoute(async (req, res) => {
    const input = z
      .object({
        days: z.coerce.number().int().min(0).optional(),
        weeks: z.coerce.number().int().min(0).optional(),
        months: z.coerce.number().int().min(0).optional(),
        customDate: z.coerce.date().optional(),
      })
      .parse(req.body);
    const current = await clock.now();
    const next = input.customDate
      ? input.customDate
      : DateTime.fromJSDate(current)
          .plus({ days: input.days ?? 0, weeks: input.weeks ?? 0, months: input.months ?? 0 })
          .toJSDate();
    const state = await clock.setSimulated(next);
    await logExecution('INFO', 'Simulated time advanced', { from: current, to: next });
    return ok(res, state);
  }),
);

devRouter.post('/reset-time', asyncRoute(async (_req, res) => ok(res, await clock.reset())));
devRouter.post('/trigger', asyncRoute(async (_req, res) => ok(res, await runSchedulerOnce())));

devRouter.post(
  '/provider-down',
  asyncRoute(async (req, res) => {
    const { value } = z.object({ value: z.boolean() }).parse(req.body);
    return ok(res, await clock.setFlag('providerDown', value));
  }),
);

devRouter.post(
  '/insufficient-funds',
  asyncRoute(async (req, res) => {
    const { value } = z.object({ value: z.boolean() }).parse(req.body);
    return ok(res, await clock.setFlag('forceInsufficientFunds', value));
  }),
);

devRouter.post(
  '/pause-worker',
  asyncRoute(async (req, res) => {
    const { value } = z.object({ value: z.boolean() }).parse(req.body);
    return ok(res, await clock.setFlag('pauseWorker', value));
  }),
);

devRouter.post(
  '/allow-self-approval',
  asyncRoute(async (req, res) => {
    const { value } = z.object({ value: z.boolean() }).parse(req.body);
    return ok(res, await clock.setFlag('allowSelfApproval', value));
  }),
);

devRouter.post(
  '/top-up',
  asyncRoute(async (req, res) => {
    const input = z.object({ userId: z.string(), amount: z.union([z.string(), z.number()]) }).parse(req.body);
    return ok(res, await fundWallet({ userId: input.userId, amount: toMinor(input.amount), method: 'MOCK' }));
  }),
);

devRouter.post(
  '/retry',
  asyncRoute(async (_req, res) => ok(res, await retryEligiblePayments())),
);

devRouter.post(
  '/replay-webhook',
  asyncRoute(async (req, res) => {
    const input = z.object({ eventId: z.string().optional(), force: z.boolean().default(false) }).parse(req.body ?? {});
    const events = await prisma.webhookEvent.findMany({
      where: input.eventId ? { id: input.eventId } : {},
      orderBy: { createdAt: 'desc' },
      take: input.eventId ? 1 : 20,
    });
    const results = [];
    for (const event of events) {
      if (input.force) {
        await prisma.webhookEvent.delete({ where: { id: event.id } });
      }
      results.push(
        await processWebhook(event.provider, event.payload as Record<string, unknown>, true),
      );
    }
    return ok(res, results);
  }),
);

devRouter.get(
  '/logs',
  asyncRoute(async (req, res) =>
    ok(res, await prisma.executionLog.findMany({ orderBy: { createdAt: 'desc' }, take: Number(req.query.take ?? 100) })),
  ),
);

devRouter.get('/ledger-check', asyncRoute(async (_req, res) => ok(res, await assertLedgerBalanced())));
