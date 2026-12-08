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
  await assertNotClaimed(id);
  const occurrences = await releaseAllPending(id, userId, schedule.amount, schedule.fee);
  await prisma.scheduleOccurrence.updateMany({
    where: { id: { in: occurrences.map((occurrence) => occurrence.id) } },
    data: { status: 'CANCELLED' },
  });
  const updated = await prisma.paymentSchedule.update({ where: { id }, data: { status: 'PAUSED' } });
  await notify({ userId, type: 'PAYMENT_CANCELLED', title: 'Schedule paused', message: `"${schedule.title}" was paused.`, data: { scheduleId: id } });
  return getSchedule(id, userId);
}

export async function resumeSchedule(id: string, userId: string) {
  const schedule = await prisma.paymentSchedule.findUnique({ where: { id } });
  if (!schedule || schedule.userId !== userId) throw notFound('Schedule not found');
  if (schedule.status === 'COMPLETED' || schedule.status === 'CANCELLED') throw badRequest('This schedule cannot be resumed');
  const now = await clock.now();
  const start = schedule.startDate.getTime() > now.getTime() ? schedule.startDate : now;
  const updated = await prisma.paymentSchedule.update({
    where: { id },
    data: { status: 'ACTIVE', nextRunAt: start },
  });
  await materializeOccurrences(id, schedule.endDate ?? DateTime.fromJSDate(start).plus({ years: 2 }).toJSDate());
  await reserveFirstOccurrence(id);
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
