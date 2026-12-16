import { DateTime } from 'luxon';
import type { Category, Frequency, PaymentSchedule, ScheduleStatus } from '@prisma/client';
import { prisma } from '../db';
import { clock } from '../clock';
import { badRequest, conflict, notFound } from '../errors';
import { generateReference } from '../auth/security';
import { generateOccurrences, nextExecutionDate, validZone } from '../lib/time';
import { getOrCreateWallet } from '../payments/service';
import { releaseReservation, reserveFunds } from '../ledger/service';
import { notify } from '../notifications/service';
import { env } from '../config';

export interface CreateScheduleInput {
  userId: string;
  businessId?: string | null;
  beneficiaryId: string;
  title: string;
  description?: string;
  category?: Category;
  amount: bigint;
  fee?: bigint;
  frequency: Frequency;
  interval?: number | null;
  customDays?: number[] | string | null;
  startDate: Date;
  endDate?: Date | null;
  maxOccurrences?: number | null;
  timezone?: string;
  notifyBeforeHours?: number;
  reserveFunds?: boolean;
  initialStatus?: ScheduleStatus;
}

function snapshotOf(beneficiary: {
  id: string;
  name: string;
  walletUserId: string | null;
  accountNumber: string | null;
  bankCode: string | null;
  bankName: string | null;
}) {
  return JSON.stringify({
    id: beneficiary.id,
    name: beneficiary.name,
    walletUserId: beneficiary.walletUserId,
    accountNumber: beneficiary.accountNumber,
    bankCode: beneficiary.bankCode,
    bankName: beneficiary.bankName,
  });
}

function validateScheduleInput(input: CreateScheduleInput) {
  if (input.amount <= 0n) throw badRequest('Schedule amount must be greater than zero');
  if (input.endDate && input.endDate.getTime() <= input.startDate.getTime()) {
    throw badRequest('End date must be after the start date');
  }
  if (input.maxOccurrences !== undefined && input.maxOccurrences !== null && input.maxOccurrences < 1) {
    throw badRequest('maxOccurrences must be at least 1');
  }
  validZone(input.timezone ?? 'Africa/Lagos');
  if (input.frequency === 'CUSTOM') {
    const days = typeof input.customDays === 'string' ? JSON.parse(input.customDays) : input.customDays;
    if (!Array.isArray(days) || days.length === 0) {
      throw badRequest('Custom schedules require at least one execution weekday');
    }
  }
}

export async function materializeOccurrences(scheduleId: string, horizon: Date): Promise<number> {
  const schedule = await prisma.paymentSchedule.findUnique({ where: { id: scheduleId } });
  if (!schedule) throw notFound('Schedule not found');
  const dates = generateOccurrences({
    startDate: schedule.startDate,
    endDate: schedule.endDate,
    maxOccurrences: schedule.maxOccurrences,
    frequency: schedule.frequency,
    interval: schedule.interval,
    customDays: schedule.customDays,
    timezone: schedule.timezone,
    horizon,
    limit: schedule.maxOccurrences ?? 1000,
  });
  if (dates.length === 0) return 0;
  const data = dates.map((scheduledFor, index) => ({
    scheduleId: schedule.id,
    occurrenceIndex: index,
    scheduledFor,
    idempotencyKey: `${schedule.id}:${index}:${scheduledFor.getTime()}`,
    status: 'PENDING' as const,
    maxAttempts: env.MAX_RETRIES,
  }));
  // Deterministic keys make regeneration idempotent. skipDuplicates handles
  // concurrent workers and repeated ticks without issuing a failing INSERT for
  // every occurrence that already exists.
  const result = await prisma.scheduleOccurrence.createMany({ data, skipDuplicates: true });
  return result.count;
}

async function reserveFirstOccurrence(scheduleId: string) {
  const schedule = await prisma.paymentSchedule.findUnique({ where: { id: scheduleId } });
  if (!schedule || !schedule.reserveFunds) return;
  const occurrence = await prisma.scheduleOccurrence.findFirst({
    where: { scheduleId, status: 'PENDING' },
    orderBy: { occurrenceIndex: 'asc' },
  });
  if (!occurrence) return;
  const wallet = await getOrCreateWallet(schedule.userId);
  try {
    await reserveFunds({
      walletId: wallet.id,
      amount: schedule.amount + schedule.fee,
      reference: `RESERVE:OCC:${occurrence.id}`,
      description: `Reservation for schedule ${schedule.title}`,
    });
  } catch {
    await prisma.paymentSchedule.update({ where: { id: scheduleId }, data: { status: 'PENDING' } });
    await notify({
      userId: schedule.userId,
      type: 'TOP_UP_REMINDER',
      title: 'Schedule waiting for funds',
      message: `Top up your wallet to activate "${schedule.title}".`,
      data: { scheduleId },
    });
  }
}

/**
 * Recompute a schedule's nextRunAt/status from its occurrences.
 *
 * A schedule is finished only when no occurrence is still active
 * (PENDING/FAILED/CLAIMED/PROCESSING) and no further occurrence can be
 * materialized. Open-ended schedules therefore stay ACTIVE: refreshing one
 * materializes the next horizon instead of completing it. A finite schedule
 * whose occurrences all ended in permanent failure (with no success) is
 * FAILED; otherwise a finished schedule is COMPLETED. Paused/cancelled
 * schedules are left alone.
 */
export async function refreshScheduleState(scheduleId: string) {
  const schedule = await prisma.paymentSchedule.findUnique({ where: { id: scheduleId } });
  if (!schedule) throw notFound('Schedule not found');
  if (schedule.status === 'PAUSED' || schedule.status === 'CANCELLED') return schedule;

  const findActive = () =>
    prisma.scheduleOccurrence.findFirst({
      where: { scheduleId, status: { in: ['PENDING', 'FAILED', 'CLAIMED', 'PROCESSING'] } },
      orderBy: { scheduledFor: 'asc' },
    });

  let active = await findActive();
  if (!active) {
    // Nothing materialized is left to run. Either the schedule is genuinely
    // exhausted, or (open-ended / long-interval schedules) the next
    // occurrence simply has not been materialized yet.
    const now = await clock.now();
    const horizon =
      schedule.endDate ??
      DateTime.fromJSDate(now.getTime() > schedule.startDate.getTime() ? now : schedule.startDate, {
        zone: schedule.timezone,
      })
        .plus({ years: 2 })
        .toJSDate();
    await materializeOccurrences(scheduleId, horizon);
    active = await findActive();
    if (!active && !schedule.endDate && !schedule.maxOccurrences && schedule.frequency !== 'ONE_TIME') {
      // Very long intervals can put the next occurrence beyond the horizon.
      const last = await prisma.scheduleOccurrence.findFirst({
        where: { scheduleId },
        orderBy: { scheduledFor: 'desc' },
      });
      const next = await computeNextRun(schedule, last?.scheduledFor ?? now);
      if (next) {
        await materializeOccurrences(scheduleId, next);
        active = await findActive();
      }
    }
  }

  if (active) {
    return prisma.paymentSchedule.update({
      where: { id: scheduleId },
      data: {
        // Preserve PENDING ("waiting for funds"); anything else that still
        // has work to do is ACTIVE.
        status: schedule.status === 'PENDING' ? 'PENDING' : 'ACTIVE',
        nextRunAt: active.nextRetryAt ?? active.scheduledFor,
      },
    });
  }

  const [successes, permanentFailures] = await Promise.all([
    prisma.scheduleOccurrence.count({ where: { scheduleId, status: 'SUCCESS' } }),
    prisma.scheduleOccurrence.count({ where: { scheduleId, status: 'PERMANENT_FAILED' } }),
  ]);
  return prisma.paymentSchedule.update({
    where: { id: scheduleId },
    data: {
      status: permanentFailures > 0 && successes === 0 ? 'FAILED' : 'COMPLETED',
      nextRunAt: null,
    },
  });
}

export async function createSchedule(input: CreateScheduleInput) {
  validateScheduleInput(input);
  const beneficiary = await prisma.beneficiary.findUnique({ where: { id: input.beneficiaryId } });
  if (!beneficiary || beneficiary.userId !== input.userId) throw notFound('Beneficiary not found');
  if (beneficiary.verificationStatus !== 'VERIFIED') throw badRequest('Beneficiary must be verified before scheduling');

  const zone = input.timezone ?? 'Africa/Lagos';
  const horizon = input.endDate ?? DateTime.fromJSDate(input.startDate, { zone }).plus({ years: 2 }).toJSDate();
  const schedule = await prisma.paymentSchedule.create({
    data: {
      userId: input.userId,
      businessId: input.businessId ?? null,
      beneficiaryId: beneficiary.id,
      title: input.title,
      description: input.description,
      category: input.category ?? beneficiary.category,
      amount: input.amount,
      fee: input.fee ?? 0n,
      currency: 'NGN',
      frequency: input.frequency,
      interval: input.interval ?? 1,
      customDays: Array.isArray(input.customDays) ? JSON.stringify(input.customDays) : (input.customDays ?? null),
      startDate: input.startDate,
      endDate: input.endDate ?? null,
      maxOccurrences: input.maxOccurrences ?? null,
      timezone: zone,
      status: input.initialStatus ?? 'ACTIVE',
      notifyBeforeHours: input.notifyBeforeHours ?? 24,
      reserveFunds: input.reserveFunds ?? true,
      beneficiarySnapshot: snapshotOf(beneficiary),
      nextRunAt: input.startDate,
    },
  });
  await materializeOccurrences(schedule.id, horizon);
  await reserveFirstOccurrence(schedule.id);
  await notify({
    userId: input.userId,
    type: 'PAYMENT_SCHEDULED',
    title: 'Payment scheduled',
    message: `"${schedule.title}" is scheduled to begin ${schedule.startDate.toISOString()}.`,
    data: { scheduleId: schedule.id },
  });
  return getSchedule(schedule.id, input.userId);
}

export async function getSchedule(id: string, userId?: string) {
  const schedule = await prisma.paymentSchedule.findUnique({
    where: { id },
    include: {
      beneficiary: { select: { id: true, name: true, category: true, accountNumber: true, bankName: true } },
      occurrences: { orderBy: { occurrenceIndex: 'asc' }, take: 100 },
      _count: { select: { occurrences: true, payments: true } },
    },
  });
  if (!schedule) throw notFound('Schedule not found');
  if (userId && schedule.userId !== userId) throw notFound('Schedule not found');
  const totalScheduled = schedule.amount * BigInt(schedule.occurrences.length);
  const completed = schedule.occurrences.filter((occurrence) => occurrence.status === 'SUCCESS').length;
  return {
    ...schedule,
    amount: schedule.amount.toString(),
    fee: schedule.fee.toString(),
    totalScheduled: totalScheduled.toString(),
    completedPayments: completed,
    remainingPayments: schedule.occurrences.length - completed,
  };
}

export async function listSchedules(userId: string, status?: ScheduleStatus) {
  const schedules = await prisma.paymentSchedule.findMany({
    where: { userId, ...(status ? { status } : {}) },
    include: {
      beneficiary: { select: { id: true, name: true, category: true } },
      _count: { select: { occurrences: true } },
    },
    orderBy: { nextRunAt: 'asc' },
  });
  return schedules.map((schedule) => ({ ...schedule, amount: schedule.amount.toString(), fee: schedule.fee.toString() }));
}

async function assertNotClaimed(scheduleId: string) {
  const claimed = await prisma.scheduleOccurrence.findFirst({
    where: { scheduleId, status: { in: ['CLAIMED', 'PROCESSING'] } },
  });
  if (claimed) {
    throw conflict('This schedule has an occurrence already claimed for processing. Try again after it completes.');
  }
}

export async function updateSchedule(id: string, userId: string, patch: Partial<CreateScheduleInput>) {
  const existing = await prisma.paymentSchedule.findUnique({ where: { id } });
  if (!existing || existing.userId !== userId) throw notFound('Schedule not found');
  await assertNotClaimed(id);
  const now = await clock.now();
  if (['COMPLETED', 'CANCELLED'].includes(existing.status)) throw badRequest('Completed or cancelled schedules cannot be edited');

  // Future, unclaimed occurrences are cancelled and regenerated so edits are
  // never silently applied to an occurrence already claimed by a worker.
  const future = await prisma.scheduleOccurrence.findMany({
    where: { scheduleId: id, status: 'PENDING', scheduledFor: { gt: now } },
  });
  for (const occurrence of future) {
    await releaseReservation({
      walletId: (await getOrCreateWallet(userId)).id,
      amount: existing.amount + existing.fee,
      reservationReference: `RESERVE:OCC:${occurrence.id}`,
      description: 'Reservation released after schedule edit',
    });
  }
  await prisma.scheduleOccurrence.deleteMany({
    where: { id: { in: future.map((occurrence) => occurrence.id) }, payment: null },
  });

  const updated = await prisma.paymentSchedule.update({
    where: { id },
    data: {
      title: patch.title ?? existing.title,
      description: patch.description ?? existing.description,
      category: patch.category ?? existing.category,
      amount: patch.amount ?? existing.amount,
      fee: patch.fee ?? existing.fee,
      frequency: patch.frequency ?? existing.frequency,
      interval: patch.interval ?? existing.interval,
      customDays: Array.isArray(patch.customDays)
        ? JSON.stringify(patch.customDays)
        : (patch.customDays ?? existing.customDays),
      startDate: patch.startDate ?? existing.startDate,
      endDate: patch.endDate === undefined ? existing.endDate : patch.endDate,
      maxOccurrences: patch.maxOccurrences === undefined ? existing.maxOccurrences : patch.maxOccurrences,
      timezone: patch.timezone ?? existing.timezone,
      notifyBeforeHours: patch.notifyBeforeHours ?? existing.notifyBeforeHours,
      reserveFunds: patch.reserveFunds ?? existing.reserveFunds,
      nextRunAt: patch.startDate ?? existing.nextRunAt,
    },
  });
  const horizon = updated.endDate ?? DateTime.fromJSDate(updated.startDate).plus({ years: 2 }).toJSDate();
  await materializeOccurrences(id, horizon);
  await reserveFirstOccurrence(id);
  return getSchedule(id, userId);
}

async function releaseAllPending(scheduleId: string, userId: string, amount: bigint, fee: bigint) {
  const occurrences = await prisma.scheduleOccurrence.findMany({ where: { scheduleId, status: 'PENDING' } });
  const wallet = await getOrCreateWallet(userId);
  for (const occurrence of occurrences) {
    await releaseReservation({
      walletId: wallet.id,
      amount: amount + fee,
      reservationReference: `RESERVE:OCC:${occurrence.id}`,
      description: 'Reservation released after schedule state change',
    });
  }
  return occurrences;
}

export async function pauseSchedule(id: string, userId: string) {
  const schedule = await prisma.paymentSchedule.findUnique({ where: { id } });
  if (!schedule || schedule.userId !== userId) throw notFound('Schedule not found');
  if (schedule.status === 'COMPLETED' || schedule.status === 'CANCELLED') {
    throw badRequest('Completed or cancelled schedules cannot be paused');
  }
  if (schedule.status === 'PAUSED') return getSchedule(id, userId);
  await assertNotClaimed(id);
  const occurrences = await releaseAllPending(id, userId, schedule.amount, schedule.fee);
  // SKIPPED (not CANCELLED) marks occurrences held by the pause: on resume,
  // future ones are reactivated and ones that fell during the pause stay
  // skipped. FAILED occurrences keep their retry state; the worker does not
  // claim anything while the schedule is PAUSED.
  await prisma.scheduleOccurrence.updateMany({
    where: { id: { in: occurrences.map((occurrence) => occurrence.id) } },
    data: { status: 'SKIPPED', claimedAt: null, claimedBy: null, leaseUntil: null },
  });
  await prisma.paymentSchedule.update({ where: { id }, data: { status: 'PAUSED', nextRunAt: null } });
  await notify({ userId, type: 'PAYMENT_CANCELLED', title: 'Schedule paused', message: `"${schedule.title}" was paused.`, data: { scheduleId: id } });
  return getSchedule(id, userId);
}

/**
 * Resume semantics: occurrences that fell due while the schedule was paused
 * are skipped (not caught up, and they still count toward maxOccurrences);
 * future occurrences are reactivated and run on their original dates. If no
 * future occurrence remains, the schedule completes instead of sitting
 * ACTIVE with nextRunAt null. Resuming an already-ACTIVE schedule repairs
 * legacy state left by the old pause implementation (future occurrences
 * stuck CANCELLED) without skipping overdue pending work.
 */
export async function resumeSchedule(id: string, userId: string) {
  const schedule = await prisma.paymentSchedule.findUnique({ where: { id } });
  if (!schedule || schedule.userId !== userId) throw notFound('Schedule not found');
  if (schedule.status === 'COMPLETED' || schedule.status === 'CANCELLED') throw badRequest('This schedule cannot be resumed');
  const wasPaused = schedule.status === 'PAUSED';
  const now = await clock.now();
  const horizon =
    schedule.endDate ??
    DateTime.fromJSDate(now.getTime() > schedule.startDate.getTime() ? now : schedule.startDate, {
      zone: schedule.timezone,
    })
      .plus({ years: 2 })
      .toJSDate();

  await prisma.paymentSchedule.update({ where: { id }, data: { status: 'ACTIVE' } });
  await materializeOccurrences(id, horizon);
  if (wasPaused) {
    // Anything pending in the past was materialized just now for a date that
    // fell during the pause; it is skipped rather than caught up.
    await prisma.scheduleOccurrence.updateMany({
      where: { scheduleId: id, status: 'PENDING', scheduledFor: { lt: now }, payment: null },
      data: { status: 'SKIPPED' },
    });
  }
  // Reactivate future occurrences held by the pause (SKIPPED) or stuck
  // CANCELLED by the previous pause implementation. Occurrences with a
  // payment attached are never resurrected.
  await prisma.scheduleOccurrence.updateMany({
    where: {
      scheduleId: id,
      status: { in: ['SKIPPED', 'CANCELLED'] },
      scheduledFor: { gte: now },
      payment: null,
    },
    data: { status: 'PENDING', claimedAt: null, claimedBy: null, leaseUntil: null, nextRetryAt: null },
  });
  const refreshed = await refreshScheduleState(id);
  if (refreshed.status === 'ACTIVE' || refreshed.status === 'PENDING') {
    await reserveFirstOccurrence(id);
    // Reserving may flip the schedule to PENDING (waiting for funds); make
    // sure nextRunAt still points at the next occurrence either way.
    await refreshScheduleState(id);
  }
  await notify({
    userId,
    type: 'PAYMENT_SCHEDULED',
    title: 'Schedule resumed',
    message: `"${schedule.title}" was resumed.`,
    data: { scheduleId: id },
  });
  return getSchedule(id, userId);
}

export async function cancelSchedule(id: string, userId: string) {
  const schedule = await prisma.paymentSchedule.findUnique({ where: { id } });
  if (!schedule || schedule.userId !== userId) throw notFound('Schedule not found');
  await assertNotClaimed(id);
  await releaseAllPending(id, userId, schedule.amount, schedule.fee);
  await prisma.scheduleOccurrence.updateMany({
    where: { scheduleId: id, status: { in: ['PENDING', 'SKIPPED'] } },
    data: { status: 'CANCELLED' },
  });
  const updated = await prisma.paymentSchedule.update({ where: { id }, data: { status: 'CANCELLED', nextRunAt: null } });
  await notify({ userId, type: 'PAYMENT_CANCELLED', title: 'Schedule cancelled', message: `"${schedule.title}" was cancelled.`, data: { scheduleId: id } });
  return getSchedule(id, userId);
}

export async function scheduleHistory(id: string, userId: string) {
  const schedule = await prisma.paymentSchedule.findUnique({ where: { id } });
  if (!schedule || schedule.userId !== userId) throw notFound('Schedule not found');
  return prisma.payment.findMany({
    where: { scheduleId: id },
    orderBy: { createdAt: 'desc' },
    include: { occurrence: true },
  });
}

export async function computeNextRun(schedule: PaymentSchedule, after: Date): Promise<Date | null> {
  return nextExecutionDate({
    startDate: schedule.startDate,
    endDate: schedule.endDate,
    maxOccurrences: schedule.maxOccurrences,
    frequency: schedule.frequency,
    interval: schedule.interval,
    customDays: schedule.customDays,
    timezone: schedule.timezone,
    after,
  });
}

export async function createOneTimeSchedule(input: Omit<CreateScheduleInput, 'frequency'>) {
  return createSchedule({ ...input, frequency: 'ONE_TIME' });
}

export function scheduleReference(id: string) {
  return generateReference(`SCH-${id.slice(0, 6)}`);
}
