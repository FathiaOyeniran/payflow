import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../db';
import { asyncRoute, ok, paginate, paginationFrom } from '../http';
import { requireAuth } from '../auth/middleware';
import { toMinor } from '../lib/money';
import { getOrCreateWallet, fundWallet } from '../payments/service';
import { ledgerBalancesForWallet } from '../ledger/service';
import { clock } from '../clock';

export const walletRouter = Router();
walletRouter.use(requireAuth);

walletRouter.get(
  '/',
  asyncRoute(async (req, res) => {
    const wallet = await getOrCreateWallet(req.user!.id);
    const ledger = await ledgerBalancesForWallet(wallet.id);
    return ok(res, {
      ...wallet,
      availableBalance: wallet.availableBalance.toString(),
      reservedBalance: wallet.reservedBalance.toString(),
      ledgerVerified: ledger.available === wallet.availableBalance && ledger.reserved === wallet.reservedBalance,
    });
  }),
);

walletRouter.get(
  '/balance',
  asyncRoute(async (req, res) => {
    const wallet = await getOrCreateWallet(req.user!.id);
    return ok(res, {
      available: wallet.availableBalance.toString(),
      reserved: wallet.reservedBalance.toString(),
      total: (wallet.availableBalance + wallet.reservedBalance).toString(),
      currency: wallet.currency,
      asOf: await clock.now(),
    });
  }),
);

walletRouter.post(
  '/fund',
  asyncRoute(async (req, res) => {
    const input = z
      .object({
        amount: z.union([z.string(), z.number()]),
        method: z.enum(['BANK_TRANSFER', 'CARD', 'MOCK']).default('MOCK'),
        provider: z.enum(['MOCK', 'PAYSTACK', 'FLUTTERWAVE']).optional(),
        accountReference: z.string().optional(),
      })
      .parse(req.body);
    const payment = await fundWallet({
      userId: req.user!.id,
      amount: toMinor(input.amount),
      method: input.method,
      provider: input.provider,
      accountReference: input.accountReference,
    });
    const wallet = await getOrCreateWallet(req.user!.id);
    return ok(res, {
      payment: { ...payment, amount: payment.amount.toString(), total: payment.total.toString() },
      wallet: { available: wallet.availableBalance.toString(), reserved: wallet.reservedBalance.toString() },
    });
  }),
);

walletRouter.get(
  '/transactions',
  asyncRoute(async (req, res) => {
    const { page, pageSize, skip } = paginationFrom(req.query as Record<string, unknown>);
    const where = { payerId: req.user!.id, type: 'FUNDING' as const };
    const [items, total] = await Promise.all([
      prisma.payment.findMany({ where, skip, take: pageSize, orderBy: { createdAt: 'desc' } }),
      prisma.payment.count({ where }),
    ]);
    return ok(res, items.map((item) => ({ ...item, amount: item.amount.toString(), total: item.total.toString() })), paginate(total, page, pageSize));
  }),
);

walletRouter.get(
  '/statement',
  asyncRoute(async (req, res) => {
    const wallet = await getOrCreateWallet(req.user!.id);
    const entries = await prisma.ledgerEntry.findMany({
      where: { account: { walletId: wallet.id } },
      include: { account: { select: { code: true } }, transaction: { select: { reference: true, type: true, occurredAt: true, description: true } } },
      orderBy: { createdAt: 'asc' },
      take: 500,
    });
    return ok(
      res,
      entries.map((entry) => ({
        date: entry.createdAt,
        reference: entry.transaction.reference,
        type: entry.transaction.type,
        description: entry.transaction.description,
        account: entry.account.code,
        direction: entry.direction,
        amount: entry.amount.toString(),
      })),
    );
  }),
);
