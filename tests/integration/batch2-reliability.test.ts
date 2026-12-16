import type { Express } from 'express';
import request from 'supertest';
import { DateTime } from 'luxon';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../backend/src/app';
import { prisma } from '../../backend/src/db';
import { clock } from '../../backend/src/clock';
import { assertLedgerBalanced, seedLedgerAccounts } from '../../backend/src/ledger/service';
import { createSchedule, pauseSchedule, resumeSchedule } from '../../backend/src/scheduling/service';
import { runSchedulerOnce } from '../../backend/src/scheduling/worker';
import { runReconciliation } from '../../backend/src/reconciliation/service';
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

describe('batch 2 reliability fixes', () => {
  it('pause then resume skips occurrences that fell during the pause and executes future ones', async () => {
    const payer = await createUser({ balance: 300_000n });
    const payee = await createUser();
    const beneficiary = await createBeneficiary({ userId: payer.id, walletUserId: payee.id, name: 'Pause resume' });
    const now = await clock.now();
    const start = DateTime.fromJSDate(now, { zone: 'Africa/Lagos' }).plus({ days: 1 }).toJSDate();

    const schedule = await createSchedule({
      userId: payer.id,
      beneficiaryId: beneficiary.id,
      title: 'Pause resume',
      amount: 10_000n,
      frequency: 'DAILY',
      interval: 1,
      maxOccurrences: 3,
      startDate: start,
      timezone: 'Africa/Lagos',
    });

    const paused = await pauseSchedule(schedule.id, payer.id);
    expect(paused.status).toBe('PAUSED');
    expect(paused.nextRunAt).toBeNull();
    expect(await walletBalance(payer.id)).toMatchObject({ available: 300_000n, reserved: 0n });

    // Resume after the first occurrence's date: it is skipped, not caught up.
    await clock.setSimulated(DateTime.fromJSDate(start, { zone: 'Africa/Lagos' }).plus({ hours: 12 }).toJSDate());
    const resumed = await resumeSchedule(schedule.id, payer.id);
    expect(resumed.status).toBe('ACTIVE');
    const occurrences = await prisma.scheduleOccurrence.findMany({
      where: { scheduleId: schedule.id },
      orderBy: { occurrenceIndex: 'asc' },
    });
    expect(occurrences.map((occurrence) => occurrence.status)).toEqual(['SKIPPED', 'PENDING', 'PENDING']);
    expect(resumed.nextRunAt?.getTime()).toBe(occurrences[1].scheduledFor.getTime());

    await clock.setSimulated(DateTime.fromJSDate(start, { zone: 'Africa/Lagos' }).plus({ days: 3 }).toJSDate());
    const result = await runSchedulerOnce();
    expect(result.claimed).toBeGreaterThanOrEqual(2);
    await runSchedulerOnce();

    const payments = await prisma.payment.findMany({ where: { scheduleId: schedule.id } });
    expect(payments).toHaveLength(2);
    expect(payments.every((payment) => payment.status === 'SUCCESS')).toBe(true);
    expect(await walletBalance(payee.id)).toMatchObject({ available: 20_000n, reserved: 0n });
    expect(await walletBalance(payer.id)).toMatchObject({ available: 280_000n, reserved: 0n });

    const finished = await prisma.paymentSchedule.findUniqueOrThrow({ where: { id: schedule.id } });
    expect(finished.status).toBe('COMPLETED');
    expect(finished.nextRunAt).toBeNull();
    expect(await assertLedgerBalanced()).toEqual({ balanced: true, discrepancies: [] });
  });

  it('resuming repairs a legacy schedule whose future occurrences were left CANCELLED', async () => {
    const payer = await createUser({ balance: 100_000n });
    const payee = await createUser();
    const beneficiary = await createBeneficiary({ userId: payer.id, walletUserId: payee.id, name: 'Legacy pause' });
    const now = await clock.now();
    const start = DateTime.fromJSDate(now, { zone: 'Africa/Lagos' }).plus({ days: 1 }).toJSDate();
    const schedule = await createSchedule({
      userId: payer.id,
      beneficiaryId: beneficiary.id,
      title: 'Legacy pause',
      amount: 10_000n,
      frequency: 'ONE_TIME',
      startDate: start,
      timezone: 'Africa/Lagos',
    });
    // Simulate the old pause implementation's broken state.
    await prisma.scheduleOccurrence.updateMany({ where: { scheduleId: schedule.id }, data: { status: 'CANCELLED' } });
    await prisma.paymentSchedule.update({ where: { id: schedule.id }, data: { status: 'ACTIVE', nextRunAt: null } });

    const resumed = await resumeSchedule(schedule.id, payer.id);
    expect(resumed.status).toBe('ACTIVE');
    expect(resumed.nextRunAt?.getTime()).toBe(start.getTime());

    await clock.setSimulated(new Date(start.getTime() + 60_000));
    await runSchedulerOnce();
    expect(await walletBalance(payee.id)).toMatchObject({ available: 10_000n, reserved: 0n });
    const finished = await prisma.paymentSchedule.findUniqueOrThrow({ where: { id: schedule.id } });
    expect(finished.status).toBe('COMPLETED');
    expect(finished.nextRunAt).toBeNull();
  });

  it('marks a completed one-time schedule COMPLETED with no next run', async () => {
    const payer = await createUser({ balance: 100_000n });
    const payee = await createUser();
    const beneficiary = await createBeneficiary({ userId: payer.id, walletUserId: payee.id, name: 'One time' });
    const now = await clock.now();
    const start = DateTime.fromJSDate(now, { zone: 'Africa/Lagos' }).plus({ days: 1 }).toJSDate();
    const schedule = await createSchedule({
      userId: payer.id,
      beneficiaryId: beneficiary.id,
      title: 'One time',
      amount: 25_000n,
      frequency: 'ONE_TIME',
      startDate: start,
      timezone: 'Africa/Lagos',
    });

    await clock.setSimulated(new Date(start.getTime() + 60_000));
    await runSchedulerOnce();

    const finished = await prisma.paymentSchedule.findUniqueOrThrow({ where: { id: schedule.id } });
    expect(finished.status).toBe('COMPLETED');
    expect(finished.nextRunAt).toBeNull();
    expect(finished.lastRunAt).not.toBeNull();
    expect(await walletBalance(payee.id)).toMatchObject({ available: 25_000n, reserved: 0n });
    expect(await assertLedgerBalanced()).toEqual({ balanced: true, discrepancies: [] });
  });

  it('treats installment amounts as naira, like every other endpoint', async () => {
    const payer = await createUser({ balance: 1_000_000n });
    const payee = await createUser();
    const beneficiary = await createBeneficiary({ userId: payer.id, walletUserId: payee.id, name: 'Installments' });
    const now = await clock.now();
    const startDate = DateTime.fromJSDate(now, { zone: 'Africa/Lagos' }).plus({ days: 30 }).toISO();

    const created = await request(app)
      .post('/api/installments')
      .set('Cookie', authCookie(payer))
      .send({
        beneficiaryId: beneficiary.id,
        title: 'Naira installments',
        totalAmount: '3000.50',
        count: 3,
        frequency: 'MONTHLY',
        startDate,
        reserveFunds: false,
      });
    expect(created.status).toBe(201);
    // ₦3,000.50 is stored as 300,050 kobo — not 3,000 kobo and not 300,050 naira.
    expect(created.body.data.totalAmount).toBe('300050');
    const amounts = (created.body.data.installments as Array<{ amount: string }>).map((item) => BigInt(item.amount));
    expect(amounts.reduce((sum, value) => sum + value, 0n)).toBe(300_050n);

    const custom = await request(app)
      .post('/api/installments')
      .set('Cookie', authCookie(payer))
      .send({
        beneficiaryId: beneficiary.id,
        title: 'Custom naira installments',
        totalAmount: '1000',
        count: 2,
        frequency: 'MONTHLY',
        startDate,
        customAmounts: ['250.25', '749.75'],
        reserveFunds: false,
      });
    expect(custom.status).toBe(201);
    expect(custom.body.data.totalAmount).toBe('100000');
    expect((custom.body.data.installments as Array<{ amount: string }>).map((item) => item.amount)).toEqual([
      '25025',
      '74975',
    ]);
  });

  it('treats manual bulk item amounts as naira, including decimals', async () => {
    const creator = await createUser({ role: 'PAYER', accountType: 'BUSINESS', balance: 100_000_000n });
    const approver = await createUser({ role: 'APPROVER', accountType: 'BUSINESS' });
    const payee = await createUser({ role: 'PAYEE' });
    const business = await createBusinessWithMembers(creator.id, approver.id);

    const created = await request(app)
      .post('/api/bulk-payments')
      .set('Cookie', authCookie(creator))
      .send({
        name: 'Decimal Payroll',
        businessId: business.id,
        items: [
          { name: 'Wallet Payee', email: payee.email, amount: '1234.56' },
          { name: 'Second Payee', email: payee.email, amount: 10.5 },
        ],
      });
    expect(created.status).toBe(201);
    // ₦1,234.56 + ₦10.50 = 124,506 kobo exactly.
    expect(created.body.data.totalAmount).toBe('124506');
    const batchId = created.body.data.id as string;

    await request(app).post(`/api/bulk-payments/${batchId}/submit`).set('Cookie', authCookie(creator));
    const approve = await request(app)
      .post(`/api/bulk-payments/${batchId}/approve`)
      .set('Cookie', authCookie(approver))
      .send({ note: 'Approved' });
    expect(approve.status).toBe(200);
    expect(await walletBalance(payee.id)).toMatchObject({ available: 124_506n, reserved: 0n });
    expect(await assertLedgerBalanced()).toEqual({ balanced: true, discrepancies: [] });
  });

  it('reports unambiguous reconciliation summary counts', async () => {
    const paymentsChecked = await prisma.payment.count();
    const run = await runReconciliation();
    const summary = run.summary as {
      totalIssues: number;
      paymentsChecked: number;
      providerTransactionsChecked: number;
      total: number;
      issueCounts: Record<string, number>;
      ledgerBalanced: boolean;
    };
    expect(summary.totalIssues).toBe(run.records.length);
    // Deprecated alias still equals the issue count for older consumers.
    expect(summary.total).toBe(summary.totalIssues);
    expect(Object.values(summary.issueCounts).reduce((sum, value) => sum + value, 0)).toBe(summary.totalIssues);
    expect(summary.paymentsChecked).toBe(paymentsChecked);
    expect(summary.providerTransactionsChecked).toBe(await prisma.providerTransaction.count());
  });
});
