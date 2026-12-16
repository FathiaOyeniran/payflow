import { Router } from 'express';
import { z } from 'zod';
import { parse } from 'csv-parse/sync';
import type { Category } from '@prisma/client';
import { prisma } from '../db';
import { clock } from '../clock';
import { asyncRoute, created, ok, paginate, paginationFrom } from '../http';
import { badRequest, forbidden, notFound } from '../errors';
import { requireAuth } from '../auth/middleware';
import { toMinor } from '../lib/money';
import { notify, notifyBusinessApprovers } from '../notifications/service';
import { createTransfer } from '../payments/service';

export const bulkRouter = Router();
bulkRouter.use(requireAuth);

async function businessForUser(userId: string, businessId?: string) {
  const membership = await prisma.businessMember.findFirst({
    where: { userId, ...(businessId ? { businessId } : {}) },
    include: { business: true },
  });
  if (!membership) throw forbidden('Business membership required');
  return membership.business;
}

function validateRow(row: Record<string, string>, index: number) {
  const errors: string[] = [];
  const name = (row.name ?? row.beneficiary ?? '').trim();
  const accountNumber = (row.accountNumber ?? row.account_number ?? '').trim();
  const bankCode = (row.bankCode ?? row.bank_code ?? '').trim();
  const email = (row.email ?? '').trim().toLowerCase();
  const rawAmount = (row.amount ?? '').trim();
  if (!name) errors.push('Missing recipient name');
  if (!email && !(accountNumber && bankCode)) errors.push('Missing wallet email or bank account details');
  let amount = 0n;
  try {
    amount = toMinor(rawAmount);
    if (amount <= 0n) errors.push('Amount must be positive');
  } catch {
    errors.push('Invalid amount');
  }
  return { rowNumber: index + 2, name, accountNumber, bankCode, email, amount, errors };
}

async function createBatchFromRows(input: {
  userId: string;
  businessId: string;
  name: string;
  rows: Array<Record<string, string>>;
}) {
  const business = await businessForUser(input.userId, input.businessId);
  const validated = input.rows.map((row, index) => validateRow(row, index));
  const batch = await prisma.bulkPaymentBatch.create({
    data: {
      businessId: business.id,
      creatorId: input.userId,
      name: input.name,
      totalAmount: 0n,
      itemCount: validated.length,
      status: 'DRAFT',
    },
  });
  let total = 0n;
  for (const row of validated) {
    let beneficiaryId: string | null = null;
    if (row.errors.length === 0) {
      if (row.email) {
        const user = await prisma.user.findUnique({ where: { email: row.email } });
        if (user) {
          const beneficiary = await prisma.beneficiary.create({
            data: {
              userId: input.userId,
              name: row.name,
              category: 'SALARY',
              walletUserId: user.id,
              verificationStatus: 'VERIFIED',
              verifiedAt: await clock.now(),
              bankName: 'Platform Wallet',
            },
          });
          beneficiaryId = beneficiary.id;
        } else {
          row.errors.push('No platform wallet found for email');
        }
      }
      if (!row.email && beneficiaryId === null) {
        const beneficiary = await prisma.beneficiary.create({
          data: {
            userId: input.userId,
            name: row.name,
            category: 'SALARY',
            accountNumber: row.accountNumber,
            bankCode: row.bankCode,
            bankName: 'Demo Bank',
            verificationStatus: 'VERIFIED',
            verifiedAt: await clock.now(),
          },
        });
        beneficiaryId = beneficiary.id;
      }
    }
    if (row.errors.length === 0) total += row.amount;
    await prisma.bulkPaymentItem.create({
      data: {
        batchId: batch.id,
        rowNumber: row.rowNumber,
        beneficiaryId,
        recipientName: row.name || `Row ${row.rowNumber}`,
        accountNumber: row.accountNumber || null,
        bankCode: row.bankCode || null,
        amount: row.amount,
        status: row.errors.length ? 'INVALID' : 'PENDING',
        validationError: row.errors.length ? row.errors.join('; ') : null,
      },
    });
  }
  const updated = await prisma.bulkPaymentBatch.update({
    where: { id: batch.id },
    data: { totalAmount: total, itemCount: validated.length },
  });
  return {
    ...updated,
    totalAmount: updated.totalAmount.toString(),
    items: await prisma.bulkPaymentItem.findMany({ where: { batchId: batch.id }, orderBy: { rowNumber: 'asc' } }),
  };
}

bulkRouter.post(
  '/import',
  asyncRoute(async (req, res) => {
    const input = z.object({ name: z.string().min(2), businessId: z.string(), csv: z.string().min(1) }).parse(req.body);
    const rows = parse(input.csv, { columns: true, skip_empty_lines: true, trim: true }) as Array<Record<string, string>>;
    if (rows.length === 0) throw badRequest('CSV contains no rows');
    if (rows.length > 1000) throw badRequest('A batch may contain at most 1000 rows');
    return created(res, await createBatchFromRows({ userId: req.user!.id, businessId: input.businessId, name: input.name, rows }));
  }),
);

bulkRouter.post(
  '/',
  asyncRoute(async (req, res) => {
    const input = z
      .object({
        name: z.string().min(2),
        businessId: z.string(),
        items: z
          .array(
            z.object({
              name: z.string().min(1),
              email: z.string().email().optional(),
              accountNumber: z.string().optional(),
              bankCode: z.string().optional(),
              amount: z.union([z.string(), z.number()]),
            }),
          )
          .min(1)
          .max(1000),
      })
      .parse(req.body);
    const rows = input.items.map((item) => ({
      name: item.name,
      email: item.email ?? '',
      accountNumber: item.accountNumber ?? '',
      bankCode: item.bankCode ?? '',
      amount: String(item.amount),
    }));
    return created(res, await createBatchFromRows({ userId: req.user!.id, businessId: input.businessId, name: input.name, rows }));
  }),
);

bulkRouter.get(
  '/',
  asyncRoute(async (req, res) => {
    const { page, pageSize, skip } = paginationFrom(req.query as Record<string, unknown>);
    const membership = await prisma.businessMember.findFirst({ where: { userId: req.user!.id } });
    if (!membership && req.user!.role !== 'ADMIN') throw forbidden('Business membership required');
    const where = req.user!.role === 'ADMIN' ? {} : { businessId: membership!.businessId };
    const [items, total] = await Promise.all([
      prisma.bulkPaymentBatch.findMany({ where, skip, take: pageSize, orderBy: { createdAt: 'desc' } }),
      prisma.bulkPaymentBatch.count({ where }),
    ]);
    return ok(res, items.map((item) => ({ ...item, totalAmount: item.totalAmount.toString() })), paginate(total, page, pageSize));
  }),
);

bulkRouter.get(
  '/:id',
  asyncRoute(async (req, res) => {
    const [batch, approvals] = await Promise.all([
      prisma.bulkPaymentBatch.findUnique({
        where: { id: req.params.id },
        include: { items: { orderBy: { rowNumber: 'asc' } } },
      }),
      prisma.approval.findMany({
        where: { entityType: 'BULK_PAYMENT', entityId: req.params.id },
        orderBy: { createdAt: 'desc' },
      }),
    ]);
    if (!batch) throw notFound('Batch not found');
    // Only members of the owning business (or an admin) may view a batch,
    // matching the submit/approve/reject checks below.
    if (req.user!.role !== 'ADMIN') await businessForUser(req.user!.id, batch.businessId);
    return ok(res, {
      ...batch,
      totalAmount: batch.totalAmount.toString(),
      items: batch.items.map((item) => ({ ...item, amount: item.amount.toString() })),
      approvals,
    });
  }),
);

bulkRouter.post(
  '/:id/submit',
  asyncRoute(async (req, res) => {
    const batch = await prisma.bulkPaymentBatch.findUnique({ where: { id: req.params.id } });
    if (!batch) throw notFound('Batch not found');
    await businessForUser(req.user!.id, batch.businessId);
    if (batch.creatorId !== req.user!.id) throw forbidden('Only the creator can submit this batch');
    if (batch.status !== 'DRAFT') throw badRequest('Only draft batches can be submitted');
    const invalid = await prisma.bulkPaymentItem.count({ where: { batchId: batch.id, status: 'INVALID' } });
    if (invalid > 0) throw badRequest(`Batch contains ${invalid} invalid rows. Remove or correct them before submission.`);
    const updated = await prisma.bulkPaymentBatch.update({
      where: { id: batch.id },
      data: { status: 'PENDING_APPROVAL', submittedAt: await clock.now() },
    });
    await notifyBusinessApprovers(batch.businessId, {
      type: 'BULK_APPROVAL_REQUIRED',
      title: 'Bulk payment approval required',
      message: `Batch "${batch.name}" is awaiting your approval.`,
      data: { batchId: batch.id },
    });
    return ok(res, { ...updated, totalAmount: updated.totalAmount.toString() });
  }),
);

bulkRouter.post(
  '/:id/approve',
  asyncRoute(async (req, res) => {
    const input = z.object({ note: z.string().optional() }).parse(req.body ?? {});
    const batch = await prisma.bulkPaymentBatch.findUnique({ where: { id: req.params.id } });
    if (!batch) throw notFound('Batch not found');
    await businessForUser(req.user!.id, batch.businessId);
    if (batch.status !== 'PENDING_APPROVAL') throw badRequest('Batch is not awaiting approval');
    if (batch.creatorId === req.user!.id) {
      const state = await clock.state();
      if (!state.allowSelfApproval) throw forbidden('You cannot approve a batch you created');
    }
    const existing = await prisma.approval.findUnique({
      where: { entityType_entityId_approverId: { entityType: 'BULK_PAYMENT', entityId: batch.id, approverId: req.user!.id } },
    });
    if (existing) throw badRequest('You have already reviewed this batch');
    await prisma.approval.create({
      data: {
        entityType: 'BULK_PAYMENT',
        entityId: batch.id,
        approverId: req.user!.id,
        decision: 'APPROVED',
        note: input.note,
      },
    });
    await prisma.bulkPaymentBatch.update({
      where: { id: batch.id },
      data: { status: 'APPROVED', approvedAt: await clock.now() },
    });
    await notify({
      userId: batch.creatorId,
      type: 'BULK_APPROVED',
      title: 'Batch approved',
      message: `"${batch.name}" was approved and payments are being processed.`,
      data: { batchId: batch.id },
    });

    // Processing only starts after a valid approval.
    const items = await prisma.bulkPaymentItem.findMany({ where: { batchId: batch.id, status: 'PENDING' } });
    for (const item of items) {
      if (!item.beneficiaryId) continue;
      try {
        const payment = await createTransfer({
          payerId: batch.creatorId,
          beneficiaryId: item.beneficiaryId,
          amount: item.amount,
          description: `${batch.name} — row ${item.rowNumber}`,
          category: 'SALARY',
          // No explicit channel: createTransfer settles platform-wallet
          // beneficiaries internally (crediting their wallet) and bank
          // beneficiaries through the mock provider.
          pinVerified: true,
          idempotencyKey: `bulk:${item.id}`,
        });
        await prisma.bulkPaymentItem.update({
          where: { id: item.id },
          data: { status: payment.status, paymentId: payment.id },
        });
      } catch {
        await prisma.bulkPaymentItem.update({ where: { id: item.id }, data: { status: 'FAILED' } });
      }
    }
    await prisma.bulkPaymentBatch.update({ where: { id: batch.id }, data: { status: 'COMPLETED' } });
    return ok(res, { batchId: batch.id, status: 'COMPLETED', processed: items.length });
  }),
);

bulkRouter.post(
  '/:id/reject',
  asyncRoute(async (req, res) => {
    const input = z.object({ note: z.string().min(2) }).parse(req.body ?? {});
    const batch = await prisma.bulkPaymentBatch.findUnique({ where: { id: req.params.id } });
    if (!batch) throw notFound('Batch not found');
    await businessForUser(req.user!.id, batch.businessId);
    if (batch.status !== 'PENDING_APPROVAL') throw badRequest('Batch is not awaiting approval');
    await prisma.approval.create({
      data: {
        entityType: 'BULK_PAYMENT',
        entityId: batch.id,
        approverId: req.user!.id,
        decision: 'REJECTED',
        note: input.note,
      },
    });
    await prisma.bulkPaymentBatch.update({ where: { id: batch.id }, data: { status: 'REJECTED' } });
    await notify({
      userId: batch.creatorId,
      type: 'BULK_REJECTED',
      title: 'Batch rejected',
      message: `"${batch.name}" was rejected: ${input.note}`,
      data: { batchId: batch.id },
    });
    return ok(res, { batchId: batch.id, status: 'REJECTED' });
  }),
);
