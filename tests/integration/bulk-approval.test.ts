import type { Express } from 'express';
import request from 'supertest';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../backend/src/app';
import { prisma } from '../../backend/src/db';
import { assertLedgerBalanced, seedLedgerAccounts } from '../../backend/src/ledger/service';
import { authCookie, createBusinessWithMembers, createUser, resetClock, walletBalance } from '../helpers/fixtures';

let app: Express;

beforeAll(async () => {
  await seedLedgerAccounts();
  app = await createApp();
});

beforeEach(async () => {
  await resetClock();
});

async function setupBatch() {
  const creator = await createUser({ role: 'PAYER', accountType: 'BUSINESS', balance: 100_000_000n });
  const approver = await createUser({ role: 'APPROVER', accountType: 'BUSINESS' });
  const business = await createBusinessWithMembers(creator.id, approver.id);

  const created = await request(app)
    .post('/api/bulk-payments')
    .set('Cookie', authCookie(creator))
    .send({
      name: 'December Payroll',
      businessId: business.id,
      items: [
        { name: 'Alice', accountNumber: '1111111111', bankCode: '058', amount: '50000' },
        { name: 'Bob', accountNumber: '2222222222', bankCode: '058', amount: '75000' },
      ],
    });
  expect(created.status).toBe(201);
  expect(created.body.data.totalAmount).toBe('12500000');
  return { creator, approver, business, batchId: created.body.data.id as string };
}

describe('bulk payment approval workflow', () => {
  it('blocks self-approval, then approves, executes and records everything exactly once', async () => {
    const { creator, approver, batchId } = await setupBatch();

    const submit = await request(app)
      .post(`/api/bulk-payments/${batchId}/submit`)
      .set('Cookie', authCookie(creator));
    expect(submit.status).toBe(200);
    expect(submit.body.data.status).toBe('PENDING_APPROVAL');

    const selfApprove = await request(app)
      .post(`/api/bulk-payments/${batchId}/approve`)
      .set('Cookie', authCookie(creator))
      .send({ note: 'self approved' });
    expect(selfApprove.status).toBe(403);

    const duplicateSelfApprove = await request(app)
      .post(`/api/bulk-payments/${batchId}/approve`)
      .set('Cookie', authCookie(approver))
      .send({ note: 'Looks good' });
    expect(duplicateSelfApprove.status).toBe(200);
    expect(duplicateSelfApprove.body.data).toMatchObject({ status: 'COMPLETED', processed: 2 });

    const replay = await request(app)
      .post(`/api/bulk-payments/${batchId}/approve`)
      .set('Cookie', authCookie(approver))
      .send({ note: 'Again' });
    expect(replay.status).toBe(400);

    const items = await prisma.bulkPaymentItem.findMany({ where: { batchId } });
    expect(items).toHaveLength(2);
    expect(items.every((item) => item.status === 'SUCCESS' && item.paymentId)).toBe(true);

    const payments = await prisma.payment.findMany({ where: { id: { in: items.map((item) => item.paymentId!) } } });
    expect(payments).toHaveLength(2);
    expect(payments.every((payment) => payment.status === 'SUCCESS')).toBe(true);

    expect(await prisma.approval.count({ where: { entityType: 'BULK_PAYMENT', entityId: batchId } })).toBe(1);
    expect(await prisma.notification.count({ where: { userId: creator.id, type: 'BULK_APPROVED' } })).toBe(1);
    expect(await walletBalance(creator.id)).toMatchObject({ available: 87_500_000n, reserved: 0n });
    expect(await assertLedgerBalanced()).toEqual({ balanced: true, discrepancies: [] });
  });

  it('credits platform-wallet recipients internally instead of provider clearing', async () => {
    const creator = await createUser({ role: 'PAYER', accountType: 'BUSINESS', balance: 100_000_000n });
    const approver = await createUser({ role: 'APPROVER', accountType: 'BUSINESS' });
    const payee = await createUser({ role: 'PAYEE', balance: 5_000n });
    const business = await createBusinessWithMembers(creator.id, approver.id);

    const created = await request(app)
      .post('/api/bulk-payments')
      .set('Cookie', authCookie(creator))
      .send({
        name: 'Wallet Payroll',
        businessId: business.id,
        items: [{ name: 'Wallet Payee', email: payee.email, amount: '10000' }],
      });
    expect(created.status).toBe(201);
    const batchId = created.body.data.id as string;

    const submit = await request(app)
      .post(`/api/bulk-payments/${batchId}/submit`)
      .set('Cookie', authCookie(creator));
    expect(submit.status).toBe(200);

    const approve = await request(app)
      .post(`/api/bulk-payments/${batchId}/approve`)
      .set('Cookie', authCookie(approver))
      .send({ note: 'Approved' });
    expect(approve.status).toBe(200);
    expect(approve.body.data).toMatchObject({ status: 'COMPLETED', processed: 1 });

    const item = await prisma.bulkPaymentItem.findFirstOrThrow({ where: { batchId } });
    expect(item.status).toBe('SUCCESS');
    const payment = await prisma.payment.findUniqueOrThrow({ where: { id: item.paymentId! } });
    expect(payment.channel).toBe('INTERNAL');
    expect(payment.type).toBe('WALLET_TRANSFER');
    expect(payment.payeeId).toBe(payee.id);
    // ₦10,000 = 1,000,000 kobo actually landed in the payee's wallet.
    expect(await walletBalance(payee.id)).toMatchObject({ available: 1_005_000n, reserved: 0n });
    expect(await walletBalance(creator.id)).toMatchObject({ available: 99_000_000n, reserved: 0n });
    expect(await assertLedgerBalanced()).toEqual({ balanced: true, discrepancies: [] });
  });

  it('rejects an unsubmitted batch without executing any payment', async () => {
    const { creator, approver, batchId } = await setupBatch();

    const earlyApprove = await request(app)
      .post(`/api/bulk-payments/${batchId}/approve`)
      .set('Cookie', authCookie(approver))
      .send({});
    expect(earlyApprove.status).toBe(400);

    const submit = await request(app)
      .post(`/api/bulk-payments/${batchId}/submit`)
      .set('Cookie', authCookie(creator));
    expect(submit.status).toBe(200);

    const rejection = await request(app)
      .post(`/api/bulk-payments/${batchId}/reject`)
      .set('Cookie', authCookie(approver))
      .send({ note: 'Budget not approved yet' });
    expect(rejection.status).toBe(200);
    expect(rejection.body.data.status).toBe('REJECTED');
    const items = await prisma.bulkPaymentItem.findMany({ where: { batchId } });
    expect(items).toHaveLength(2);
    expect(items.every((item) => item.status === 'PENDING' && item.paymentId === null)).toBe(true);
    expect(await walletBalance(creator.id)).toMatchObject({ available: 100_000_000n, reserved: 0n });
    expect(await assertLedgerBalanced()).toEqual({ balanced: true, discrepancies: [] });
  });
});
