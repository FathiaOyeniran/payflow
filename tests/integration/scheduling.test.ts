import { DateTime } from 'luxon';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '../../backend/src/db';
import { clock } from '../../backend/src/clock';
import { assertLedgerBalanced, seedLedgerAccounts } from '../../backend/src/ledger/service';
import { createSchedule, materializeOccurrences } from '../../backend/src/scheduling/service';
import { runSchedulerOnce } from '../../backend/src/scheduling/worker';
import { createBeneficiary, createUser, resetClock, walletBalance } from '../helpers/fixtures';

beforeAll(async () => {
  await seedLedgerAccounts();
});

beforeEach(async () => {
  await resetClock();
});

describe('scheduled payment execution and recovery', () => {
  it('executes every due occurrence once after time travel', async () => {
    const payer = await createUser({ balance: 300_000n });
    const payee = await createUser();
    const beneficiary = await createBeneficiary({ userId: payer.id, walletUserId: payee.id, name: 'Daily allowance' });
    const now = await clock.now();
    const start = DateTime.fromJSDate(now, { zone: 'Africa/Lagos' }).plus({ days: 1 }).toJSDate();

    const schedule = await createSchedule({
      userId: payer.id,
      beneficiaryId: beneficiary.id,
      title: 'Daily allowance',
      amount: 50_000n,
      frequency: 'DAILY',
      interval: 1,
      maxOccurrences: 3,
      startDate: start,
      timezone: 'Africa/Lagos',
    });
    expect(schedule.occurrences).toHaveLength(3);
    expect(await walletBalance(payer.id)).toMatchObject({ available: 250_000n, reserved: 50_000n });

    await clock.setSimulated(DateTime.fromJSDate(start, { zone: 'Africa/Lagos' }).plus({ days: 3 }).toJSDate());

    const first = await runSchedulerOnce();
    expect(first.claimed).toBeGreaterThanOrEqual(3);
    await runSchedulerOnce();

    const payments = await prisma.payment.findMany({ where: { scheduleId: schedule.id } });
    expect(payments).toHaveLength(3);
    expect(payments.every((payment) => payment.status === 'SUCCESS')).toBe(true);
    expect(await walletBalance(payer.id)).toMatchObject({ available: 150_000n, reserved: 0n });
    expect(await walletBalance(payee.id)).toMatchObject({ available: 150_000n, reserved: 0n });
    expect(await assertLedgerBalanced()).toEqual({ balanced: true, discrepancies: [] });
  });

  it('materializes duplicate occurrences idempotently under concurrent ticks', async () => {
    const payer = await createUser({ balance: 100_000n });
    const payee = await createUser();
    const beneficiary = await createBeneficiary({ userId: payer.id, walletUserId: payee.id, name: 'Idempotent generation' });
    const now = await clock.now();
    const start = DateTime.fromJSDate(now, { zone: 'Africa/Lagos' }).plus({ days: 1 }).toJSDate();
    const horizon = DateTime.fromJSDate(start, { zone: 'Africa/Lagos' }).plus({ days: 10 }).toJSDate();
    const schedule = await createSchedule({
      userId: payer.id,
      beneficiaryId: beneficiary.id,
      title: 'Idempotent generation',
      amount: 10_000n,
      frequency: 'DAILY',
      interval: 1,
      maxOccurrences: 3,
      startDate: start,
      timezone: 'Africa/Lagos',
    });

    expect(await prisma.scheduleOccurrence.count({ where: { scheduleId: schedule.id } })).toBe(3);
    const [first, second] = await Promise.all([
      materializeOccurrences(schedule.id, horizon),
      materializeOccurrences(schedule.id, horizon),
    ]);
    expect(first + second).toBe(0);
    expect(await materializeOccurrences(schedule.id, horizon)).toBe(0);
    expect(await prisma.scheduleOccurrence.count({ where: { scheduleId: schedule.id } })).toBe(3);
    expect(await assertLedgerBalanced()).toEqual({ balanced: true, discrepancies: [] });
  });

  it('recovers an occurrence left claimed by a crashed worker without double payment', async () => {
    const payer = await createUser({ balance: 200_000n });
    const payee = await createUser();
    const beneficiary = await createBeneficiary({ userId: payer.id, walletUserId: payee.id, name: 'Crash test' });
    const now = await clock.now();
    const start = DateTime.fromJSDate(now, { zone: 'Africa/Lagos' }).plus({ days: 1 }).toJSDate();
    const schedule = await createSchedule({
      userId: payer.id,
      beneficiaryId: beneficiary.id,
      title: 'Crash recovery',
      amount: 40_000n,
      frequency: 'ONE_TIME',
      startDate: start,
      timezone: 'Africa/Lagos',
    });

    const occurrence = await prisma.scheduleOccurrence.findFirstOrThrow({ where: { scheduleId: schedule.id } });
    await prisma.scheduleOccurrence.update({
      where: { id: occurrence.id },
      data: {
        status: 'CLAIMED',
        claimedAt: new Date(now.getTime() - 10 * 60_000),
        claimedBy: 'worker-that-crashed',
        leaseUntil: new Date(now.getTime() - 5 * 60_000),
      },
    });
    await clock.setSimulated(new Date(start.getTime() + 60_000));

    const result = await runSchedulerOnce();
    expect(result.claimed).toBeGreaterThanOrEqual(1);
    const payments = await prisma.payment.findMany({ where: { scheduleId: schedule.id } });
    expect(payments).toHaveLength(1);
    expect(payments[0].status).toBe('SUCCESS');
    const recovered = await prisma.scheduleOccurrence.findUniqueOrThrow({ where: { id: occurrence.id } });
    expect(recovered.status).toBe('SUCCESS');
    expect(await assertLedgerBalanced()).toEqual({ balanced: true, discrepancies: [] });
  });

  it('skips the scheduler while the simulation pause flag is set', async () => {
    await clock.setFlag('pauseWorker', true);
    const result = await runSchedulerOnce();
    expect(result).toEqual({ claimed: 0, skipped: true });
  });
});
