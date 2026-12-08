import { Router } from 'express';
import { z } from 'zod';
import type { Category } from '@prisma/client';
import { prisma } from '../db';
import { asyncRoute, created, ok, paginate, paginationFrom } from '../http';
import { badRequest, forbidden, notFound } from '../errors';
import { requireAuth, requirePin } from '../auth/middleware';
import { audit, notify } from '../notifications/service';

export const beneficiariesRouter = Router();
beneficiariesRouter.use(requireAuth);

const categoryEnum = z.enum([
  'RENT',
  'SALARY',
  'SCHOOL_FEES',
  'BILLS',
  'SUPPLIERS',
  'FAMILY',
  'SUBSCRIPTIONS',
  'LOAN',
  'OTHER',
]);

const createSchema = z.object({
  name: z.string().min(2).max(150),
  category: categoryEnum.default('OTHER'),
  label: z.string().max(80).optional(),
  walletEmail: z.string().email().optional(),
  accountNumber: z.string().min(8).max(20).optional(),
  bankCode: z.string().min(3).max(10).optional(),
  bankName: z.string().max(100).optional(),
  autoVerify: z.boolean().default(false),
});

function serialize(beneficiary: Record<string, unknown>) {
  return beneficiary;
}

beneficiariesRouter.post(
  '/',
  asyncRoute(async (req, res) => {
    const input = createSchema.parse(req.body);
    if (!input.walletEmail && !(input.accountNumber && input.bankCode)) {
      throw badRequest('Provide either a wallet email or bank account details');
    }
    let walletUserId: string | null = null;
    if (input.walletEmail) {
      const walletUser = await prisma.user.findUnique({ where: { email: input.walletEmail.toLowerCase() } });
      if (!walletUser) throw badRequest('No platform wallet found for that email');
      walletUserId = walletUser.id;
    }
    let bankAccountId: string | null = null;
    if (input.accountNumber && input.bankCode) {
      const bankAccount = await prisma.bankAccount.upsert({
        where: { accountNumber_bankCode: { accountNumber: input.accountNumber, bankCode: input.bankCode } },
        update: {},
        create: {
          accountName: input.name,
          accountNumber: input.accountNumber,
          bankCode: input.bankCode,
          bankName: input.bankName ?? 'Demo Bank',
        },
      });
      bankAccountId = bankAccount.id;
    }
    const beneficiary = await prisma.beneficiary.create({
      data: {
        userId: req.user!.id,
        name: input.name,
        category: input.category as Category,
        label: input.label,
        walletUserId,
        bankAccountId,
        accountNumber: input.accountNumber ?? null,
        bankCode: input.bankCode ?? null,
        bankName: input.bankName ?? (walletUserId ? 'Platform Wallet' : 'Demo Bank'),
        verificationStatus: input.autoVerify ? 'VERIFIED' : 'PENDING',
        verifiedAt: input.autoVerify ? await import('../clock').then((m) => m.clock.now()) : null,
      },
    });
    await audit({
      actorId: req.user!.id,
      action: 'BENEFICIARY_CREATED',
      entityType: 'BENEFICIARY',
      entityId: beneficiary.id,
      metadata: { name: beneficiary.name, category: beneficiary.category },
      ip: req.ip,
      userAgent: req.get('user-agent'),
    });
    return created(res, serialize(beneficiary));
  }),
);

beneficiariesRouter.get(
  '/',
  asyncRoute(async (req, res) => {
    const { page, pageSize, skip } = paginationFrom(req.query as Record<string, unknown>);
    const search = typeof req.query.search === 'string' ? req.query.search : '';
    const category = typeof req.query.category === 'string' ? req.query.category : undefined;
    const where = {
      userId: req.user!.id,
      ...(search ? { OR: [{ name: { contains: search, mode: 'insensitive' as const } }, { label: { contains: search, mode: 'insensitive' as const } }] } : {}),
      ...(category ? { category: category as Category } : {}),
    };
    const [items, total] = await Promise.all([
      prisma.beneficiary.findMany({ where, skip, take: pageSize, orderBy: { createdAt: 'desc' } }),
      prisma.beneficiary.count({ where }),
    ]);
    return ok(res, items, paginate(total, page, pageSize));
  }),
);

beneficiariesRouter.get(
  '/:id',
  asyncRoute(async (req, res) => {
    const beneficiary = await prisma.beneficiary.findFirst({ where: { id: req.params.id, userId: req.user!.id } });
    if (!beneficiary) throw notFound('Beneficiary not found');
    const payments = await prisma.payment.findMany({
      where: { beneficiaryId: beneficiary.id },
      orderBy: { createdAt: 'desc' },
      take: 20,
    });
    return ok(res, { ...beneficiary, recentPayments: payments });
  }),
);

beneficiariesRouter.patch(
  '/:id',
  asyncRoute(async (req, res) => {
    const input = z
      .object({
        name: z.string().min(2).max(150).optional(),
        category: categoryEnum.optional(),
        label: z.string().max(80).nullable().optional(),
        accountNumber: z.string().min(8).max(20).optional(),
        bankCode: z.string().min(3).max(10).optional(),
        bankName: z.string().max(100).optional(),
        pin: z.string().min(4),
      })
      .parse(req.body);
    const beneficiary = await prisma.beneficiary.findFirst({ where: { id: req.params.id, userId: req.user!.id } });
    if (!beneficiary) throw notFound('Beneficiary not found');
    await requirePin(req, req.user!.id, input.pin);
    const accountChanged =
      (input.accountNumber !== undefined && input.accountNumber !== beneficiary.accountNumber) ||
      (input.bankCode !== undefined && input.bankCode !== beneficiary.bankCode);
    const updated = await prisma.beneficiary.update({
      where: { id: beneficiary.id },
      data: {
        name: input.name ?? beneficiary.name,
        category: (input.category as Category) ?? beneficiary.category,
        label: input.label === undefined ? beneficiary.label : input.label,
        accountNumber: input.accountNumber ?? beneficiary.accountNumber,
        bankCode: input.bankCode ?? beneficiary.bankCode,
        bankName: input.bankName ?? beneficiary.bankName,
        verificationStatus: accountChanged ? 'PENDING' : beneficiary.verificationStatus,
        verifiedAt: accountChanged ? null : beneficiary.verifiedAt,
      },
    });
    if (accountChanged) {
      await notify({
        userId: req.user!.id,
        type: 'BENEFICIARY_CHANGED',
        title: 'Beneficiary account details changed',
        message: `${beneficiary.name} now requires re-verification. Existing schedules continue to use the previous verified details.`,
        data: { beneficiaryId: beneficiary.id },
      });
      await audit({
        actorId: req.user!.id,
        action: 'BENEFICIARY_ACCOUNT_CHANGED',
        entityType: 'BENEFICIARY',
        entityId: beneficiary.id,
        metadata: { previous: beneficiary.accountNumber, next: updated.accountNumber },
        ip: req.ip,
      });
    }
    return ok(res, updated);
  }),
);

beneficiariesRouter.post(
  '/:id/verify',
  asyncRoute(async (req, res) => {
    const { pin } = z.object({ pin: z.string().min(4) }).parse(req.body);
    await requirePin(req, req.user!.id, pin);
    const beneficiary = await prisma.beneficiary.findFirst({ where: { id: req.params.id, userId: req.user!.id } });
    if (!beneficiary) throw notFound('Beneficiary not found');
    if (!beneficiary.walletUserId && !(beneficiary.accountNumber && beneficiary.bankCode)) {
      throw badRequest('Beneficiary has no verifiable account details');
    }
    const { clock } = await import('../clock');
    const updated = await prisma.beneficiary.update({
      where: { id: beneficiary.id },
      data: { verificationStatus: 'VERIFIED', verifiedAt: await clock.now() },
    });
    await notify({
      userId: req.user!.id,
      type: 'SYSTEM',
      title: 'Beneficiary verified',
      message: `${beneficiary.name} can now receive payments.`,
      data: { beneficiaryId: beneficiary.id },
    });
    return ok(res, updated);
  }),
);

beneficiariesRouter.delete(
  '/:id',
  asyncRoute(async (req, res) => {
    const beneficiary = await prisma.beneficiary.findFirst({ where: { id: req.params.id, userId: req.user!.id } });
    if (!beneficiary) throw notFound('Beneficiary not found');
    const activeSchedules = await prisma.paymentSchedule.count({
      where: { beneficiaryId: beneficiary.id, status: { in: ['ACTIVE', 'PENDING', 'PAUSED'] } },
    });
    if (activeSchedules > 0) throw forbidden('Cancel or complete active schedules before deleting this beneficiary');
    await prisma.beneficiary.delete({ where: { id: beneficiary.id } });
    await audit({
      actorId: req.user!.id,
      action: 'BENEFICIARY_DELETED',
      entityType: 'BENEFICIARY',
      entityId: beneficiary.id,
      ip: req.ip,
    });
    return ok(res, { deleted: true });
  }),
);
