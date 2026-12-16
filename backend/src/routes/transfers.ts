import { Router } from 'express';
import { z } from 'zod';
import type { Category, PaymentChannel, Prisma } from '@prisma/client';
import { prisma } from '../db';
import { asyncRoute, created, ok, paginate, paginationFrom } from '../http';
import { badRequest, forbidden, notFound } from '../errors';
import { requireAuth, requirePin } from '../auth/middleware';
import { toMinor } from '../lib/money';
import { clock } from '../clock';
import { createTransfer, executePayment, retryFailedPayment } from '../payments/service';
import { createOneTimeSchedule } from '../scheduling/service';

export const transfersRouter = Router();
transfersRouter.use(requireAuth);

const createSchema = z.object({
  beneficiaryId: z.string(),
  amount: z.union([z.string(), z.number()]),
  pin: z.string().min(4),
  description: z.string().max(300).optional(),
  category: z.enum(['RENT', 'SALARY', 'SCHOOL_FEES', 'BILLS', 'SUPPLIERS', 'FAMILY', 'SUBSCRIPTIONS', 'LOAN', 'OTHER']).optional(),
  channel: z.enum(['INTERNAL', 'MOCK', 'PAYSTACK', 'FLUTTERWAVE']).optional(),
  scheduledFor: z.coerce.date().optional(),
  idempotencyKey: z.string().min(8).max(200).optional(),
});

transfersRouter.post(
  '/',
  asyncRoute(async (req, res) => {
    const input = createSchema.parse(req.body);
    await requirePin(req, req.user!.id, input.pin);
    const amount = toMinor(input.amount);
    // Client idempotency key from the Idempotency-Key header or the body,
    // namespaced by payer so keys cannot collide across accounts. A repeat
    // submission with the same key returns the original payment instead of
    // paying twice. Requests without a key keep the previous behaviour.
    const headerKey = req.headers['idempotency-key'];
    const clientKey = input.idempotencyKey ?? (typeof headerKey === 'string' && headerKey.trim() ? headerKey.trim() : undefined);
    if (clientKey && (clientKey.length < 8 || clientKey.length > 200)) {
      throw badRequest('Idempotency-Key must be between 8 and 200 characters');
    }
    if (input.scheduledFor && input.scheduledFor.getTime() > (await clock.now()).getTime()) {
      if (clientKey) throw badRequest('Idempotency-Key is not supported for scheduled transfers yet');
      const schedule = await createOneTimeSchedule({
        userId: req.user!.id,
        beneficiaryId: input.beneficiaryId,
        title: input.description ?? 'Scheduled transfer',
        description: input.description,
        category: input.category as Category | undefined,
        amount,
        startDate: input.scheduledFor,
      });
      return created(res, { mode: 'SCHEDULED', schedule });
    }
    const payment = await createTransfer({
      payerId: req.user!.id,
      beneficiaryId: input.beneficiaryId,
      amount,
      description: input.description,
      category: input.category as Category | undefined,
      channel: input.channel as PaymentChannel | undefined,
      pinVerified: true,
      idempotencyKey: clientKey ? `transfer:${req.user!.id}:${clientKey}` : undefined,
    });
    return created(res, { mode: 'IMMEDIATE', payment: { ...payment, amount: payment.amount.toString(), total: payment.total.toString() } });
  }),
);

transfersRouter.get(
  '/',
  asyncRoute(async (req, res) => {
    const { page, pageSize, skip } = paginationFrom(req.query as Record<string, unknown>);
    const where: Prisma.PaymentWhereInput = { payerId: req.user!.id, type: { in: ['WALLET_TRANSFER', 'BANK_TRANSFER'] } };
    const [items, total] = await Promise.all([
      prisma.payment.findMany({ where, skip, take: pageSize, orderBy: { createdAt: 'desc' } }),
      prisma.payment.count({ where }),
    ]);
    return ok(res, items.map((item) => ({ ...item, amount: item.amount.toString(), total: item.total.toString() })), paginate(total, page, pageSize));
  }),
);

transfersRouter.get(
  '/:id',
  asyncRoute(async (req, res) => {
    const payment = await prisma.payment.findFirst({
      where: { id: req.params.id, payerId: req.user!.id },
      include: { beneficiary: true, occurrence: true, ledgerTransactions: { include: { entries: true } } },
    });
    if (!payment) throw notFound('Transfer not found');
    return ok(res, {
      ...payment,
      amount: payment.amount.toString(),
      fee: payment.fee.toString(),
      total: payment.total.toString(),
      ledgerTransactions: payment.ledgerTransactions.map((tx) => ({
        ...tx,
        entries: tx.entries.map((entry) => ({ ...entry, amount: entry.amount.toString() })),
      })),
    });
  }),
);

transfersRouter.post(
  '/:id/confirm',
  asyncRoute(async (req, res) => {
    const { pin } = z.object({ pin: z.string().min(4) }).parse(req.body);
    await requirePin(req, req.user!.id, pin);
    const payment = await prisma.payment.findFirst({ where: { id: req.params.id, payerId: req.user!.id } });
    if (!payment) throw notFound('Transfer not found');
    if (!['PENDING', 'FAILED'].includes(payment.status)) throw forbidden('This transfer can no longer be confirmed');
    const updated = await executePayment(payment.id);
    return ok(res, { ...updated, amount: updated.amount.toString(), total: updated.total.toString() });
  }),
);

transfersRouter.post(
  '/:id/retry',
  asyncRoute(async (req, res) => {
    // Retrying moves money again, so it requires the transaction PIN
    // just like creating or confirming a transfer.
    const { pin } = z.object({ pin: z.string().min(4) }).parse(req.body ?? {});
    await requirePin(req, req.user!.id, pin);
    const payment = await prisma.payment.findFirst({ where: { id: req.params.id, payerId: req.user!.id } });
    if (!payment) throw notFound('Transfer not found');
    const updated = await retryFailedPayment(payment.id);
    return ok(res, { ...updated, amount: updated.amount.toString(), total: updated.total.toString() });
  }),
);
