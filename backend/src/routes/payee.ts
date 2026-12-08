import { Router } from 'express';
import { prisma } from '../db';
import { asyncRoute, ok, paginate, paginationFrom } from '../http';
import { requireAuth } from '../auth/middleware';
import { notFound } from '../errors';

export const payeeRouter = Router();
payeeRouter.use(requireAuth);

async function payeeData(userId: string) {
  const [plans, incoming, expected] = await Promise.all([
    prisma.installmentPlan.findMany({
      where: { payeeId: userId },
      include: { beneficiary: { select: { name: true } }, installments: { orderBy: { index: 'asc' } } },
    }),
    prisma.payment.findMany({
      where: { payeeId: userId, status: 'SUCCESS' },
      orderBy: { createdAt: 'desc' },
      take: 10,
    }),
    prisma.scheduleOccurrence.findMany({
      where: { schedule: { userId: { not: userId } }, status: { in: ['PENDING', 'FAILED'] } },
      take: 0,
    }),
  ]);
  const now = new Date();
  const received = incoming.reduce((sum, payment) => sum + payment.amount, 0n);
  const expectedTotal = plans.reduce((sum, plan) => sum + plan.totalAmount, 0n);
  const outstanding = plans.reduce(
    (sum, plan) => sum + plan.installments.filter((i) => i.status !== 'PAID').reduce((s, i) => s + i.amount, 0n),
    0n,
  );
  const upcoming = plans.flatMap((plan) =>
    plan.installments
      .filter((installment) => installment.status === 'PENDING' && installment.dueDate.getTime() >= now.getTime())
      .map((installment) => ({ planId: plan.id, title: plan.title, amount: installment.amount, dueDate: installment.dueDate })),
  );
  const overdue = plans.flatMap((plan) =>
    plan.installments
      .filter((installment) => installment.status !== 'PAID' && installment.dueDate.getTime() < now.getTime())
      .map((installment) => ({ planId: plan.id, title: plan.title, amount: installment.amount, dueDate: installment.dueDate })),
  );
  return {
    expectedTotal: expectedTotal.toString(),
    received: received.toString(),
    outstanding: outstanding.toString(),
    activePlans: plans.filter((plan) => plan.status === 'ACTIVE').length,
    upcoming,
    overdue,
    recentIncoming: incoming,
    plans: plans.map((plan) => ({
      ...plan,
      totalAmount: plan.totalAmount.toString(),
      installmentAmount: plan.installmentAmount.toString(),
      received: plan.installments.filter((i) => i.status === 'PAID').reduce((s, i) => s + i.amount, 0n).toString(),
    })),
  };
}

payeeRouter.get('/dashboard', asyncRoute(async (req, res) => ok(res, await payeeData(req.user!.id))));

payeeRouter.get(
  '/expected-payments',
  asyncRoute(async (req, res) => {
    const { page, pageSize, skip } = paginationFrom(req.query as Record<string, unknown>);
    const plans = await prisma.installmentPlan.findMany({
      where: { payeeId: req.user!.id },
      include: { installments: { orderBy: { dueDate: 'asc' } } },
      skip,
      take: pageSize,
    });
    const expected = plans.flatMap((plan) =>
      plan.installments
        .filter((installment) => installment.status !== 'PAID')
        .map((installment) => ({
          planId: plan.id,
          title: plan.title,
          installmentIndex: installment.index,
          amount: installment.amount,
          dueDate: installment.dueDate,
          status: installment.status,
        })),
    );
    return ok(res, expected, paginate(expected.length, page, pageSize));
  }),
);

payeeRouter.get(
  '/payment-history',
  asyncRoute(async (req, res) => {
    const { page, pageSize, skip } = paginationFrom(req.query as Record<string, unknown>);
    const where = { payeeId: req.user!.id };
    const [items, total] = await Promise.all([
      prisma.payment.findMany({ where, skip, take: pageSize, orderBy: { createdAt: 'desc' } }),
      prisma.payment.count({ where }),
    ]);
    return ok(res, items, paginate(total, page, pageSize));
  }),
);

payeeRouter.get(
  '/installments/:id',
  asyncRoute(async (req, res) => {
    const plan = await prisma.installmentPlan.findFirst({
      where: { id: req.params.id, payeeId: req.user!.id },
      include: { installments: { orderBy: { index: 'asc' } } },
    });
    if (!plan) throw notFound('Installment plan not found');
    return ok(res, plan);
  }),
);
