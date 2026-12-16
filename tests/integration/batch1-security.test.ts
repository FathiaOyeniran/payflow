import type { Express } from 'express';
import request from 'supertest';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../backend/src/app';
import { prisma } from '../../backend/src/db';
import { env } from '../../backend/src/config';
import { assertLedgerBalanced, seedLedgerAccounts } from '../../backend/src/ledger/service';
import { createTransfer, fundWallet } from '../../backend/src/payments/service';
import {
  authCookie,
  createBeneficiary,
  createBusinessWithMembers,
  createUser,
  resetClock,
  walletBalance,
} from '../helpers/fixtures';

let app: Express;

beforeAll(async () => {
  await seedLedgerAccounts();
  app = await createApp();
});

beforeEach(async () => {
  await resetClock();
});

describe('batch 1 money and security fixes', () => {
  it('does not return a password reset token in production', async () => {
    const user = await createUser();
    const original = env.NODE_ENV;
    env.NODE_ENV = 'production';
    try {
      const response = await request(app).post('/api/auth/forgot-password').send({ email: user.email });
      expect(response.status).toBe(200);
      expect(response.body.data.resetToken).toBeUndefined();
      expect(JSON.stringify(response.body)).not.toMatch(/resetToken/);
    } finally {
      env.NODE_ENV = original;
    }
    // The token itself was still issued (hashed) for the email flow, and
    // the in-app notification must not carry the raw token either.
    expect(await prisma.userToken.count({ where: { userId: user.id, type: 'PASSWORD_RESET' } })).toBe(1);
    const notification = await prisma.notification.findFirst({
      where: { userId: user.id, title: 'Password reset requested' },
      orderBy: { createdAt: 'desc' },
    });
    expect(JSON.stringify(notification?.data ?? {})).not.toMatch(/token/);
  });

  it('does not expose password or PIN hashes in the admin user list', async () => {
    const admin = await createUser({ role: 'ADMIN' });
    const target = await createUser();
    const response = await request(app)
      .get(`/api/admin/users?search=${encodeURIComponent(target.email)}`)
      .set('Cookie', authCookie(admin));
    expect(response.status).toBe(200);
    expect(response.body.data).toHaveLength(1);
    const listed = response.body.data[0];
    expect(listed.id).toBe(target.id);
    expect(listed).not.toHaveProperty('passwordHash');
    expect(listed).not.toHaveProperty('pinHash');
    expect(JSON.stringify(response.body)).not.toMatch(/passwordHash|pinHash/);
    // Fields the admin UI relies on are still present.
    expect(listed.wallet).toMatchObject({ availableBalance: '0', reservedBalance: '0' });
    expect(listed._count).toMatchObject({ paymentsSent: 0 });
  });

  it('restricts bulk batch viewing to business members and admins', async () => {
    const creator = await createUser({ role: 'PAYER', accountType: 'BUSINESS', balance: 100_000_000n });
    const approver = await createUser({ role: 'APPROVER', accountType: 'BUSINESS' });
    const outsider = await createUser();
    const admin = await createUser({ role: 'ADMIN' });
    const business = await createBusinessWithMembers(creator.id, approver.id);

    const created = await request(app)
      .post('/api/bulk-payments')
      .set('Cookie', authCookie(creator))
      .send({
        name: 'Private Payroll',
        businessId: business.id,
        items: [{ name: 'Alice', accountNumber: '1111111111', bankCode: '058', amount: '1000' }],
      });
    expect(created.status).toBe(201);
    const batchId = created.body.data.id as string;

    const outsiderView = await request(app).get(`/api/bulk-payments/${batchId}`).set('Cookie', authCookie(outsider));
    expect(outsiderView.status).toBe(403);

    const memberView = await request(app).get(`/api/bulk-payments/${batchId}`).set('Cookie', authCookie(approver));
    expect(memberView.status).toBe(200);
    expect(memberView.body.data.id).toBe(batchId);

    const adminView = await request(app).get(`/api/bulk-payments/${batchId}`).set('Cookie', authCookie(admin));
    expect(adminView.status).toBe(200);
  });

  it('restricts manually running due schedules to admins', async () => {
    const payer = await createUser();
    const admin = await createUser({ role: 'ADMIN' });

    const payerRun = await request(app).post('/api/schedules/run-due').set('Cookie', authCookie(payer)).send({});
    expect(payerRun.status).toBe(403);

    const adminRun = await request(app).post('/api/schedules/run-due').set('Cookie', authCookie(admin)).send({});
    expect(adminRun.status).toBe(200);
  });

  it('requires the transaction PIN to retry a failed transfer', async () => {
    const payer = await createUser();
    const beneficiary = await createBeneficiary({ userId: payer.id, name: 'Retry payee', accountNumber: '1234567890' });
    const failed = await createTransfer({
      payerId: payer.id,
      beneficiaryId: beneficiary.id,
      amount: 40_000n,
      pinVerified: true,
      channel: 'MOCK',
    });
    expect(failed.status).toBe('FAILED');
    await fundWallet({ userId: payer.id, amount: 100_000n, method: 'MOCK' });

    const noPin = await request(app)
      .post(`/api/transfers/${failed.id}/retry`)
      .set('Cookie', authCookie(payer))
      .send({});
    expect(noPin.status).toBe(400);

    const wrongPin = await request(app)
      .post(`/api/transfers/${failed.id}/retry`)
      .set('Cookie', authCookie(payer))
      .send({ pin: '9999' });
    expect(wrongPin.status).toBe(403);
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: failed.id } })).status).toBe('FAILED');

    const retried = await request(app)
      .post(`/api/transfers/${failed.id}/retry`)
      .set('Cookie', authCookie(payer))
      .send({ pin: payer.pin });
    expect(retried.status).toBe(200);
    expect(retried.body.data.status).toBe('SUCCESS');
    expect(await walletBalance(payer.id)).toMatchObject({ available: 60_000n, reserved: 0n });
    expect(await assertLedgerBalanced()).toEqual({ balanced: true, discrepancies: [] });
  });

  it('does not double-pay when a transfer is resubmitted with the same idempotency key', async () => {
    const payer = await createUser({ balance: 100_000n });
    const payee = await createUser();
    const beneficiary = await createBeneficiary({ userId: payer.id, walletUserId: payee.id, name: 'Idempotent payee' });
    const payload = { beneficiaryId: beneficiary.id, amount: '500', pin: payer.pin };

    const first = await request(app)
      .post('/api/transfers')
      .set('Cookie', authCookie(payer))
      .set('Idempotency-Key', 'checkout-attempt-1')
      .send(payload);
    expect(first.status).toBe(201);
    expect(first.body.data.payment.status).toBe('SUCCESS');

    const replay = await request(app)
      .post('/api/transfers')
      .set('Cookie', authCookie(payer))
      .set('Idempotency-Key', 'checkout-attempt-1')
      .send(payload);
    expect(replay.status).toBe(201);
    expect(replay.body.data.payment.id).toBe(first.body.data.payment.id);

    // Body key works too, and a different key is a genuinely new payment.
    const second = await request(app)
      .post('/api/transfers')
      .set('Cookie', authCookie(payer))
      .send({ ...payload, idempotencyKey: 'checkout-attempt-2' });
    expect(second.status).toBe(201);
    expect(second.body.data.payment.id).not.toBe(first.body.data.payment.id);

    // ₦500 = 50,000 kobo, paid exactly twice in total (once per key).
    expect(await walletBalance(payee.id)).toMatchObject({ available: 100_000n, reserved: 0n });
    expect(await walletBalance(payer.id)).toMatchObject({ available: 0n, reserved: 0n });
    expect(await prisma.payment.count({ where: { payerId: payer.id, beneficiaryId: beneficiary.id } })).toBe(2);
    expect(await assertLedgerBalanced()).toEqual({ balanced: true, discrepancies: [] });
  });

  it('rejects reusing an idempotency key for a different transfer', async () => {
    const payer = await createUser({ balance: 100_000n });
    const payee = await createUser();
    const beneficiary = await createBeneficiary({ userId: payer.id, walletUserId: payee.id, name: 'Key reuse payee' });

    const first = await request(app)
      .post('/api/transfers')
      .set('Cookie', authCookie(payer))
      .set('Idempotency-Key', 'shared-key-123')
      .send({ beneficiaryId: beneficiary.id, amount: '100', pin: payer.pin });
    expect(first.status).toBe(201);

    const conflict = await request(app)
      .post('/api/transfers')
      .set('Cookie', authCookie(payer))
      .set('Idempotency-Key', 'shared-key-123')
      .send({ beneficiaryId: beneficiary.id, amount: '200', pin: payer.pin });
    expect(conflict.status).toBe(409);
    expect(await walletBalance(payee.id)).toMatchObject({ available: 10_000n, reserved: 0n });
  });
});
