import { Router } from 'express';
import { z } from 'zod';
import type { Category, Frequency } from '@prisma/client';
import { prisma } from '../db';
import { asyncRoute, created, ok, paginate, paginationFrom } from '../http';
import { requireAuth, requireRole } from '../auth/middleware';
import { toMinor } from '../lib/money';
import {
  cancelSchedule,
  createSchedule,
  getSchedule,
  listSchedules,
  pauseSchedule,
  resumeSchedule,
  scheduleHistory,
  updateSchedule,
} from '../scheduling/service';
import { runSchedulerOnce } from '../scheduling/worker';

export const schedulesRouter = Router();
schedulesRouter.use(requireAuth);

const categoryEnum = z.enum(['RENT', 'SALARY', 'SCHOOL_FEES', 'BILLS', 'SUPPLIERS', 'FAMILY', 'SUBSCRIPTIONS', 'LOAN', 'OTHER']);
const frequencyEnum = z.enum(['ONE_TIME', 'DAILY', 'WEEKLY', 'MONTHLY', 'LAST_FRIDAY', 'CUSTOM']);

const createSchema = z.object({
  beneficiaryId: z.string(),
  title: z.string().min(2).max(150),
  description: z.string().max(500).optional(),
  category: categoryEnum.optional(),
  amount: z.union([z.string(), z.number()]),
  fee: z.union([z.string(), z.number()]).optional(),
  frequency: frequencyEnum,
  interval: z.coerce.number().int().min(1).max(365).optional(),
  customDays: z.array(z.coerce.number().int().min(1).max(7)).optional(),
  startDate: z.coerce.date(),
  endDate: z.coerce.date().optional(),
  maxOccurrences: z.coerce.number().int().min(1).max(1000).optional(),
  timezone: z.string().optional(),
  notifyBeforeHours: z.coerce.number().int().min(0).max(720).optional(),
  reserveFunds: z.boolean().optional(),
});

schedulesRouter.post(
  '/',
  asyncRoute(async (req, res) => {
    const input = createSchema.parse(req.body);
    const schedule = await createSchedule({
      userId: req.user!.id,
      beneficiaryId: input.beneficiaryId,
      title: input.title,
      description: input.description,
      category: input.category as Category | undefined,
      amount: toMinor(input.amount),
      fee: input.fee === undefined ? 0n : toMinor(input.fee),
      frequency: input.frequency as Frequency,
      interval: input.interval,
      customDays: input.customDays,
      startDate: input.startDate,
      endDate: input.endDate,
      maxOccurrences: input.maxOccurrences,
      timezone: input.timezone,
      notifyBeforeHours: input.notifyBeforeHours,
      reserveFunds: input.reserveFunds,
    });
    return created(res, schedule);
  }),
);

schedulesRouter.get(
  '/',
  asyncRoute(async (req, res) => {
    const { page, pageSize, skip } = paginationFrom(req.query as Record<string, unknown>);
    const status = typeof req.query.status === 'string' ? (req.query.status as never) : undefined;
    const [items, total] = await Promise.all([
      prisma.paymentSchedule.findMany({
        where: { userId: req.user!.id, ...(status ? { status } : {}) },
        skip,
        take: pageSize,
        orderBy: { nextRunAt: 'asc' },
        include: { beneficiary: { select: { id: true, name: true, category: true } }, _count: { select: { occurrences: true } } },
      }),
      prisma.paymentSchedule.count({ where: { userId: req.user!.id, ...(status ? { status } : {}) } }),
    ]);
    return ok(res, items, paginate(total, page, pageSize));
  }),
);

schedulesRouter.get(
  '/:id',
  asyncRoute(async (req, res) => ok(res, await getSchedule(req.params.id, req.user!.id))),
);

schedulesRouter.patch(
  '/:id',
  asyncRoute(async (req, res) => {
    const input = createSchema.partial().parse(req.body);
    const patch = {
      ...input,
      ...(input.amount !== undefined ? { amount: toMinor(input.amount) } : {}),
      ...(input.fee !== undefined ? { fee: toMinor(input.fee) } : {}),
    } as Parameters<typeof updateSchedule>[2];
    return ok(res, await updateSchedule(req.params.id, req.user!.id, patch));
  }),
);

schedulesRouter.post('/:id/pause', asyncRoute(async (req, res) => ok(res, await pauseSchedule(req.params.id, req.user!.id))));
schedulesRouter.post('/:id/resume', asyncRoute(async (req, res) => ok(res, await resumeSchedule(req.params.id, req.user!.id))));
schedulesRouter.delete('/:id', asyncRoute(async (req, res) => ok(res, await cancelSchedule(req.params.id, req.user!.id))));
schedulesRouter.get('/:id/history', asyncRoute(async (req, res) => ok(res, await scheduleHistory(req.params.id, req.user!.id))));

// Manually triggering the global scheduler is an admin/dev operation
// (the worker runs it automatically; /api/dev/trigger is the dev route).
schedulesRouter.post(
  '/run-due',
  requireRole('ADMIN'),
  asyncRoute(async (_req, res) => {
    const result = await runSchedulerOnce();
    return ok(res, result);
  }),
);
