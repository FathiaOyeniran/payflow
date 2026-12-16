import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../db';
import { asyncRoute, ok, paginate, paginationFrom } from '../http';
import { requireAuth, requireRole } from '../auth/middleware';
import { assertLedgerBalanced } from '../ledger/service';
import { latestReconciliation, resolveReconciliationIssue, runReconciliation } from '../reconciliation/service';
import { audit, notify } from '../notifications/service';

export const adminRouter = Router();
adminRouter.use(requireAuth, requireRole('ADMIN'));

adminRouter.get(
  '/dashboard',
  asyncRoute(async (_req, res) => {
    const [
      totalUsers,
      activeUsers,
      walletTotals,
      totalTransactions,
      successfulTransactions,
      failedTransactions,
      pendingTransactions,
      activeSchedules,
      batches,
      providerEvents,
    ] = await Promise.all([
      prisma.user.count(),
      prisma.user.count({ where: { status: 'ACTIVE' } }),
      prisma.wallet.aggregate({ _sum: { availableBalance: true, reservedBalance: true } }),
      prisma.payment.count(),
      prisma.payment.count({ where: { status: 'SUCCESS' } }),
      prisma.payment.count({ where: { status: { in: ['FAILED', 'PERMANENT_FAILED'] } } }),
      prisma.payment.count({ where: { status: { in: ['PENDING', 'PROCESSING'] } } }),
      prisma.paymentSchedule.count({ where: { status: 'ACTIVE' } }),
      prisma.bulkPaymentBatch.count(),
      prisma.providerTransaction.count(),
    ]);
    return ok(res, {
      totalUsers,
      activeUsers,
      totalWalletBalance: ((walletTotals._sum.availableBalance ?? 0n) + (walletTotals._sum.reservedBalance ?? 0n)).toString(),
      reservedBalance: (walletTotals._sum.reservedBalance ?? 0n).toString(),
      totalTransactions,
      successfulTransactions,
      failedTransactions,
      pendingTransactions,
      activeSchedules,
      bulkBatches: batches,
      providerEvents,
    });
  }),
);

adminRouter.get(
  '/users',
  asyncRoute(async (req, res) => {
    const { page, pageSize, skip } = paginationFrom(req.query as Record<string, unknown>);
    const search = typeof req.query.search === 'string' ? req.query.search : '';
    const where = search
      ? {
          OR: [
            { fullName: { contains: search, mode: 'insensitive' as const } },
            { email: { contains: search, mode: 'insensitive' as const } },
          ],
        }
      : {};
    const [users, total] = await Promise.all([
      prisma.user.findMany({
        where,
        skip,
        take: pageSize,
        orderBy: { createdAt: 'desc' },
        // Explicit select so credential material (passwordHash, pinHash)
        // and other internal fields never leave the API.
        select: {
          id: true,
          email: true,
          phone: true,
          fullName: true,
          role: true,
          accountType: true,
          status: true,
          emailVerifiedAt: true,
          failedLoginAttempts: true,
          lockedUntil: true,
          createdAt: true,
          updatedAt: true,
          wallet: {
            select: { id: true, currency: true, availableBalance: true, reservedBalance: true, createdAt: true, updatedAt: true },
          },
          _count: { select: { paymentsSent: true } },
        },
      }),
      prisma.user.count({ where }),
    ]);
    return ok(res, users, paginate(total, page, pageSize));
  }),
);

adminRouter.post(
  '/users/:id/suspend',
  asyncRoute(async (req, res) => {
    const input = z.object({ suspended: z.boolean().default(true), reason: z.string().optional() }).parse(req.body ?? {});
    const user = await prisma.user.update({
      where: { id: req.params.id },
      data: { status: input.suspended ? 'SUSPENDED' : 'ACTIVE' },
    });
    await audit({
      actorId: req.user!.id,
      action: input.suspended ? 'USER_SUSPENDED' : 'USER_REACTIVATED',
      entityType: 'USER',
      entityId: user.id,
      metadata: { reason: input.reason },
      ip: req.ip,
    });
    await notify({
      userId: user.id,
      type: 'SECURITY_ALERT',
      title: input.suspended ? 'Account suspended' : 'Account reactivated',
      message: input.reason ?? 'Your account status was changed by an administrator.',
    });
    return ok(res, { id: user.id, status: user.status });
  }),
);

adminRouter.get(
  '/transactions',
  asyncRoute(async (req, res) => {
    const { page, pageSize, skip } = paginationFrom(req.query as Record<string, unknown>);
    const [items, total] = await Promise.all([
      prisma.payment.findMany({ skip, take: pageSize, orderBy: { createdAt: 'desc' } }),
      prisma.payment.count(),
    ]);
    return ok(res, items, paginate(total, page, pageSize));
  }),
);

adminRouter.get(
  '/schedules',
  asyncRoute(async (req, res) =>
    ok(res, await prisma.paymentSchedule.findMany({ include: { _count: { select: { occurrences: true } } }, orderBy: { createdAt: 'desc' }, take: 200 })),
  ),
);

adminRouter.get(
  '/failed-payments',
  asyncRoute(async (_req, res) =>
    ok(res, await prisma.payment.findMany({ where: { status: { in: ['FAILED', 'PERMANENT_FAILED'] } }, orderBy: { createdAt: 'desc' }, take: 200 })),
  ),
);

adminRouter.get(
  '/reconciliation',
  asyncRoute(async (_req, res) => ok(res, await latestReconciliation())),
);

adminRouter.post(
  '/reconciliation/run',
  asyncRoute(async (_req, res) => ok(res, await runReconciliation())),
);

adminRouter.post(
  '/reconciliation/:id/resolve',
  asyncRoute(async (req, res) => {
    const input = z.object({ status: z.enum(['RESOLVED', 'FALSE_POSITIVE']), note: z.string().optional() }).parse(req.body);
    return ok(res, await resolveReconciliationIssue(req.params.id, input.status, input.note));
  }),
);

adminRouter.get(
  '/audit-logs',
  asyncRoute(async (req, res) => {
    const { page, pageSize, skip } = paginationFrom(req.query as Record<string, unknown>);
    const [items, total] = await Promise.all([
      prisma.auditLog.findMany({ skip, take: pageSize, orderBy: { createdAt: 'desc' } }),
      prisma.auditLog.count(),
    ]);
    return ok(res, items, paginate(total, page, pageSize));
  }),
);

adminRouter.get(
  '/ledger-check',
  asyncRoute(async (_req, res) => ok(res, await assertLedgerBalanced())),
);

adminRouter.get(
  '/provider-events',
  asyncRoute(async (_req, res) =>
    ok(res, await prisma.providerTransaction.findMany({ orderBy: { createdAt: 'desc' }, take: 200 })),
  ),
);
