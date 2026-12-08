import { Router } from 'express';
import PDFDocument from 'pdfkit';
import { Prisma } from '@prisma/client';
import { prisma } from '../db';
import { asyncRoute, ok, paginate, paginationFrom } from '../http';
import { notFound } from '../errors';
import { requireAuth } from '../auth/middleware';
import { formatMoney } from '../lib/money';

export const transactionsRouter = Router();
transactionsRouter.use(requireAuth);

transactionsRouter.get(
  '/',
  asyncRoute(async (req, res) => {
    const { page, pageSize, skip } = paginationFrom(req.query as Record<string, unknown>);
    const query = req.query as Record<string, string | undefined>;
    const where: Prisma.PaymentWhereInput = {
      OR: [{ payerId: req.user!.id }, { payeeId: req.user!.id }],
    };
    if (query.type) where.type = query.type as Prisma.EnumPaymentTypeFilter;
    if (query.status) where.status = query.status as Prisma.EnumPaymentStatusFilter;
    if (query.category) where.category = query.category as Prisma.EnumCategoryFilter;
    if (query.beneficiaryId) where.beneficiaryId = query.beneficiaryId;
    if (query.dateFrom || query.dateTo) {
      where.createdAt = {
        ...(query.dateFrom ? { gte: new Date(query.dateFrom) } : {}),
        ...(query.dateTo ? { lte: new Date(query.dateTo) } : {}),
      };
    }
    if (query.minAmount) where.total = { ...(where.total as object), gte: BigInt(Math.round(Number(query.minAmount) * 100)) };
    if (query.maxAmount) where.total = { ...(where.total as object), lte: BigInt(Math.round(Number(query.maxAmount) * 100)) };
    if (query.search) {
      where.OR = [
        { reference: { contains: query.search, mode: 'insensitive' } },
        { description: { contains: query.search, mode: 'insensitive' } },
      ];
    }
    const [items, total] = await Promise.all([
      prisma.payment.findMany({
        where,
        skip,
        take: pageSize,
        orderBy: { createdAt: 'desc' },
        include: { beneficiary: { select: { name: true } }, payer: { select: { fullName: true } } },
      }),
      prisma.payment.count({ where }),
    ]);
    return ok(res, items, paginate(total, page, pageSize));
  }),
);

transactionsRouter.get(
  '/export.csv',
  asyncRoute(async (req, res) => {
    const payments = await prisma.payment.findMany({
      where: { OR: [{ payerId: req.user!.id }, { payeeId: req.user!.id }] },
      orderBy: { createdAt: 'desc' },
      take: 10_000,
    });
    const lines = [
      'reference,date,type,description,amount,fee,total,status,category',
      ...payments.map((payment) =>
        [
          payment.reference,
          payment.createdAt.toISOString(),
          payment.type,
          JSON.stringify(payment.description ?? ''),
          (Number(payment.amount) / 100).toFixed(2),
          (Number(payment.fee) / 100).toFixed(2),
          (Number(payment.total) / 100).toFixed(2),
          payment.status,
          payment.category,
        ].join(','),
      ),
    ];
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename="wallet-statement.csv"');
    return res.send(lines.join('\n'));
  }),
);

transactionsRouter.get(
  '/:id',
  asyncRoute(async (req, res) => {
    const payment = await prisma.payment.findFirst({
      where: { id: req.params.id, OR: [{ payerId: req.user!.id }, { payeeId: req.user!.id }] },
      include: {
        beneficiary: true,
        payer: { select: { id: true, fullName: true, email: true } },
        payee: { select: { id: true, fullName: true, email: true } },
        ledgerTransactions: { include: { entries: { include: { account: { select: { code: true } } } } } },
        providerTransactions: true,
      },
    });
    if (!payment) throw notFound('Transaction not found');
    return ok(res, payment);
  }),
);

transactionsRouter.get(
  '/:id/receipt',
  asyncRoute(async (req, res) => {
    const payment = await prisma.payment.findFirst({
      where: { id: req.params.id, OR: [{ payerId: req.user!.id }, { payeeId: req.user!.id }] },
      include: { payer: true, payee: true, beneficiary: true },
    });
    if (!payment) throw notFound('Transaction not found');
    const doc = new PDFDocument({ size: 'A4', margin: 50 });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
    doc.fontSize(22).fillColor('#2563EB').text('Payment Receipt');
    doc.moveDown().fontSize(10).fillColor('#64748B').text(`Reference: ${payment.reference}`);
    doc.text(`Date: ${payment.createdAt.toISOString()}`);
    doc.text(`Status: ${payment.status}`);
    doc.moveDown().fontSize(12).fillColor('#0F172A').text(`Amount: ${formatMoney(payment.amount)}`);
    doc.text(`Fee: ${formatMoney(payment.fee)}`);
    doc.text(`Total: ${formatMoney(payment.total)}`);
    doc.moveDown().text(`From: ${payment.payer.fullName} (${payment.payer.email})`);
    doc.text(`To: ${payment.payee?.fullName ?? payment.beneficiary?.name ?? 'External bank account'}`);
    doc.text(`Description: ${payment.description ?? '-'}`);
    doc.moveDown().fontSize(9).fillColor('#64748B').text('Simulated/test environment. No real money was moved.');
    doc.end();
    const buffer = await done;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="receipt-${payment.reference}.pdf"`);
    return res.send(buffer);
  }),
);
