import { Router } from 'express';
import { z } from 'zod';
import type { Frequency } from '@prisma/client';
import { prisma } from '../db';
import { asyncRoute, created, ok } from '../http';
import { badRequest, notFound } from '../errors';
import { requireAuth } from '../auth/middleware';
import { generateOccurrences } from '../lib/time';
import { formatMoney, toMinor } from '../lib/money';
import { createSchedule } from '../scheduling/service';

export const installmentsRouter = Router();
installmentsRouter.use(requireAuth);

function splitEvenly(total: bigint, count: number, custom?: bigint[]): bigint[] {
  if (custom) {
    if (custom.length !== count) throw badRequest('Custom amounts must match the installment count');
    const sum = custom.reduce((acc, value) => acc + value, 0n);
    if (sum !== total) throw badRequest(`Custom installment amounts must total ${formatMoney(total)}`);
    if (custom.some((value) => value <= 0n)) throw badRequest('Installment amounts must be positive');
    return custom;
  }
  const base = total / BigInt(count);
  const amounts = Array.from({ length: count }, () => base);
  amounts[count - 1] += total - base * BigInt(count);
  return amounts;
}

installmentsRouter.post(
  '/',
  asyncRoute(async (req, res) => {
    const input = z
      .object({
        beneficiaryId: z.string(),
        title: z.string().min(2).max(150),
        description: z.string().optional(),
        totalAmount: z.union([z.string(), z.number()]),
        count: z.coerce.number().int().min(2).max(60),
        frequency: z.enum(['DAILY', 'WEEKLY', 'MONTHLY', 'LAST_FRIDAY']).default('MONTHLY'),
        startDate: z.coerce.date(),
        customAmounts: z.array(z.union([z.string(), z.number()])).optional(),
        reserveFunds: z.boolean().default(true),
      })
      .parse(req.body);
    const beneficiary = await prisma.beneficiary.findFirst({
      where: { id: input.beneficiaryId, userId: req.user!.id },
    });
    if (!beneficiary) throw notFound('Beneficiary not found');
    if (beneficiary.verificationStatus !== 'VERIFIED') throw badRequest('Verify the beneficiary first');
    const total = toMinor(input.totalAmount);
    if (total <= 0n) throw badRequest('Total amount must be positive');
    const amounts = splitEvenly(total, input.count, input.customAmounts?.map((value) => toMinor(value)));
    const dates = generateOccurrences({
      startDate: input.startDate,
      frequency: input.frequency as Frequency,
      maxOccurrences: input.count,
      timezone: 'Africa/Lagos',
      limit: input.count,
    });
    if (dates.length !== input.count) throw badRequest('Could not generate all installment dates');

    const plan = await prisma.installmentPlan.create({
      data: {
        payerId: req.user!.id,
        payeeId: beneficiary.walletUserId ?? req.user!.id,
        beneficiaryId: beneficiary.id,
        title: input.title,
        totalAmount: total,
        installmentAmount: amounts[0],
        count: input.count,
        paidCount: 0,
        frequency: input.frequency as Frequency,
        startDate: input.startDate,
        endDate: dates[dates.length - 1],
        customAmounts: input.customAmounts ? JSON.stringify(amounts.map((value) => value.toString())) : null,
      },
    });

    for (let index = 0; index < input.count; index += 1) {
      const schedule = await createSchedule({
        userId: req.user!.id,
        beneficiaryId: beneficiary.id,
        title: `${input.title} — installment ${index + 1}/${input.count}`,
        description: input.description ?? input.title,
        category: beneficiary.category,
        amount: amounts[index],
        frequency: 'ONE_TIME',
        startDate: dates[index],
        timezone: 'Africa/Lagos',
        reserveFunds: input.reserveFunds,
        initialStatus: 'ACTIVE',
      });
      await prisma.installment.create({
        data: {
          planId: plan.id,
          index: index + 1,
          amount: amounts[index],
          dueDate: dates[index],
          status: 'PENDING',
          scheduleId: (schedule as { id: string }).id,
        },
      });
    }
    return created(res, await getInstallmentPlan(plan.id, req.user!.id));
  }),
);

async function getInstallmentPlan(id: string, userId: string) {
  const plan = await prisma.installmentPlan.findUnique({
    where: { id },
    include: { installments: { orderBy: { index: 'asc' } }, beneficiary: true },
  });
  if (!plan) throw notFound('Installment plan not found');
  if (plan.payerId !== userId && plan.payeeId !== userId) throw notFound('Installment plan not found');
  const received = plan.installments
    .filter((installment) => installment.status === 'PAID')
    .reduce((sum, installment) => sum + installment.amount, 0n);
  return {
    ...plan,
    totalAmount: plan.totalAmount.toString(),
    installmentAmount: plan.installmentAmount.toString(),
    received: received.toString(),
    outstanding: (plan.totalAmount - received).toString(),
    progress: Number(((received * 10000n) / plan.totalAmount).toString()) / 100,
    nextExpectedDate: plan.installments.find((installment) => installment.status === 'PENDING')?.dueDate ?? null,
    installments: plan.installments.map((installment) => ({ ...installment, amount: installment.amount.toString() })),
  };
}

installmentsRouter.get(
  '/',
  asyncRoute(async (req, res) => {
    const plans = await prisma.installmentPlan.findMany({
      where: { OR: [{ payerId: req.user!.id }, { payeeId: req.user!.id }] },
      include: { beneficiary: { select: { id: true, name: true, category: true } }, _count: { select: { installments: true } } },
      orderBy: { createdAt: 'desc' },
    });
    return ok(res, plans.map((plan) => ({ ...plan, totalAmount: plan.totalAmount.toString(), installmentAmount: plan.installmentAmount.toString() })));
  }),
);

installmentsRouter.get(
  '/:id',
  asyncRoute(async (req, res) => {
    return ok(res, await getInstallmentPlan(req.params.id, req.user!.id));
  }),
);
