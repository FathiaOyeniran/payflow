import crypto from 'node:crypto';
import type { Payment, ScheduleOccurrence, PaymentSchedule } from '@prisma/client';
import { prisma } from '../db';
import { clock } from '../clock';
import { env } from '../config';
import { generateReference } from '../auth/security';
import { addMinutes } from '../lib/time';
import { logExecution, notify } from '../notifications/service';
import { executePayment, getOrCreateWallet } from '../payments/service';
import { materializeOccurrences, refreshScheduleState } from './service';
import { reserveFunds } from '../ledger/service';

const workerId = `worker-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;

async function materializeDueSchedules(now: Date) {
  const horizon = addMinutes(now, env.CLOCK_LOOKAHEAD_HOURS * 60);
  const schedules = await prisma.paymentSchedule.findMany({
    where: { status: { in: ['ACTIVE', 'PENDING'] }, OR: [{ nextRunAt: { lte: horizon } }, { nextRunAt: null }] },
  });
  for (const schedule of schedules) {
    await materializeOccurrences(schedule.id, horizon);
    // Sets nextRunAt from the earliest active occurrence (including due
    // ones) and completes finite schedules that have nothing left to run.
    await refreshScheduleState(schedule.id);
  }
}

async function recoverStaleLeases(now: Date) {
  const stale = await prisma.scheduleOccurrence.findMany({
    where: { status: { in: ['CLAIMED', 'PROCESSING'] }, leaseUntil: { lt: now } },
  });
  for (const occurrence of stale) {
    const payment = await prisma.payment.findUnique({ where: { occurrenceId: occurrence.id } });
    const status = payment?.status === 'SUCCESS' ? 'SUCCESS' : 'PENDING';
    await prisma.scheduleOccurrence.update({
      where: { id: occurrence.id },
      data: {
        status,
        claimedAt: null,
        claimedBy: null,
        leaseUntil: null,
        ...(status === 'PENDING' ? { attempts: occurrence.attempts } : {}),
      },
    });
    await logExecution('WARN', 'Recovered stale execution lease', { occurrenceId: occurrence.id, status }, workerId);
  }
}

async function claimDueOccurrences(now: Date, limit: number) {
  const leaseUntil = addMinutes(now, Math.ceil(env.LEASE_SECONDS / 60) || 1);
  return prisma.$queryRaw<
    Array<{
      id: string;
      scheduleId: string;
      occurrenceIndex: number;
      scheduledFor: Date;
      idempotencyKey: string;
      attempts: number;
      maxAttempts: number;
    }>
  >`
    UPDATE "ScheduleOccurrence" AS o
    SET status = 'CLAIMED', "claimedAt" = ${now}, "claimedBy" = ${workerId}, "leaseUntil" = ${leaseUntil}
    WHERE o.id IN (
      SELECT o2.id FROM "ScheduleOccurrence" o2
      JOIN "PaymentSchedule" s ON s.id = o2."scheduleId"
      WHERE o2.status IN ('PENDING', 'FAILED')
        AND o2."scheduledFor" <= ${now}
        AND (o2."nextRetryAt" IS NULL OR o2."nextRetryAt" <= ${now})
        AND s.status IN ('ACTIVE', 'PENDING')
        AND (o2."leaseUntil" IS NULL OR o2."leaseUntil" <= ${now})
      ORDER BY o2."scheduledFor" ASC
      LIMIT ${limit}
      FOR UPDATE OF o2 SKIP LOCKED
    )
    RETURNING o.id, o."scheduleId", o."occurrenceIndex", o."scheduledFor", o."idempotencyKey", o.attempts, o."maxAttempts"
  `;
}

async function ensurePayment(occurrence: ScheduleOccurrence, schedule: PaymentSchedule): Promise<Payment> {
  const existing = await prisma.payment.findUnique({ where: { occurrenceId: occurrence.id } });
  if (existing) return existing;
  const snapshot = schedule.beneficiarySnapshot ? (JSON.parse(schedule.beneficiarySnapshot) as Record<string, unknown>) : {};
  const payeeId = typeof snapshot.walletUserId === 'string' ? snapshot.walletUserId : null;
  const reference = generateReference('SCH');
  const total = schedule.amount + schedule.fee;
  const wallet = await getOrCreateWallet(schedule.userId);
  const installment = await prisma.installment.findUnique({ where: { scheduleId: schedule.id } });
  // Re-reserve defensively if the occurrence lost its reservation (e.g. after a
  // crash between claim and settlement). Idempotent by reference.
  await reserveFunds({
    walletId: wallet.id,
    amount: total,
    reference: `RESERVE:OCC:${occurrence.id}`,
    description: `Recovery reservation for ${schedule.title}`,
  });
  return prisma.payment.create({
    data: {
      reference,
      idempotencyKey: occurrence.idempotencyKey,
      payerId: schedule.userId,
      payeeId,
      beneficiaryId: schedule.beneficiaryId,
      scheduleId: schedule.id,
      occurrenceId: occurrence.id,
      type: payeeId ? 'WALLET_TRANSFER' : 'BANK_TRANSFER',
      amount: schedule.amount,
      fee: schedule.fee,
      total,
      status: 'PENDING',
      channel: payeeId ? 'INTERNAL' : 'MOCK',
      description: schedule.description ?? schedule.title,
      category: schedule.category,
      reservationReference: `RESERVE:OCC:${occurrence.id}`,
      pinVerifiedAt: await clock.now(),
      maxRetries: occurrence.maxAttempts,
      metadata: JSON.stringify({
        beneficiarySnapshot: snapshot,
        occurrenceIndex: occurrence.occurrenceIndex,
        ...(installment ? { installmentId: installment.id } : {}),
      }),
    },
  });
}

async function processOccurrence(
  claimed: { id: string; scheduleId: string; occurrenceIndex: number; idempotencyKey: string },
) {
  const occurrence = await prisma.scheduleOccurrence.findUnique({ where: { id: claimed.id } });
  const schedule = await prisma.paymentSchedule.findUnique({ where: { id: claimed.scheduleId } });
  if (!occurrence || !schedule) return;
  await prisma.scheduleOccurrence.update({ where: { id: occurrence.id }, data: { status: 'PROCESSING' } });

  const existing = await prisma.payment.findUnique({ where: { occurrenceId: occurrence.id } });
  if (existing?.status === 'SUCCESS') {
    await prisma.scheduleOccurrence.update({ where: { id: occurrence.id }, data: { status: 'SUCCESS' } });
    await refreshScheduleState(schedule.id);
    return;
  }
  if (existing && ['CANCELLED', 'REFUNDED'].includes(existing.status)) {
    await prisma.scheduleOccurrence.update({ where: { id: occurrence.id }, data: { status: 'CANCELLED' } });
    await refreshScheduleState(schedule.id);
    return;
  }
  if (existing?.status === 'PERMANENT_FAILED' && occurrence.status !== 'PERMANENT_FAILED') {
    await prisma.scheduleOccurrence.update({ where: { id: occurrence.id }, data: { status: 'PERMANENT_FAILED' } });
    await refreshScheduleState(schedule.id);
    return;
  }

  try {
    const payment = await ensurePayment(occurrence, schedule);
    const result = await executePayment(payment.id, { reservationReference: `RESERVE:OCC:${occurrence.id}` });
    await prisma.scheduleOccurrence.update({
      where: { id: occurrence.id },
      data: {
        status:
          result.status === 'SUCCESS'
            ? 'SUCCESS'
            : result.status === 'PERMANENT_FAILED'
              ? 'PERMANENT_FAILED'
              : result.status === 'PROCESSING'
                ? 'PROCESSING'
                : 'FAILED',
        attempts: result.retryCount,
        nextRetryAt: result.nextRetryAt,
        lastError: result.failureReason,
        claimedAt: null,
        claimedBy: null,
        leaseUntil: null,
      },
    });
    await logExecution(
      result.status === 'SUCCESS' ? 'INFO' : 'ERROR',
      `Occurrence ${occurrence.occurrenceIndex} finished with ${result.status}`,
      { occurrenceId: occurrence.id, paymentId: payment.id, reference: payment.reference },
      workerId,
    );
  } catch (error) {
    await prisma.scheduleOccurrence.update({
      where: { id: occurrence.id },
      data: {
        status: 'FAILED',
        lastError: error instanceof Error ? error.message : 'WORKER_ERROR',
        claimedAt: null,
        claimedBy: null,
        leaseUntil: null,
        nextRetryAt: addMinutes(await clock.now(), 10),
      },
    });
    await logExecution('ERROR', 'Occurrence processing failed', { occurrenceId: occurrence.id, error: String(error) }, workerId);
  }
  await prisma.paymentSchedule.update({ where: { id: schedule.id }, data: { lastRunAt: await clock.now() } });
  // Advance nextRunAt, or complete/fail the schedule if this was its last
  // occurrence (one-time schedules previously stayed ACTIVE forever).
  await refreshScheduleState(schedule.id);
}

async function notifyUpcoming(now: Date) {
  const horizon = addMinutes(now, 24 * 60);
  const occurrences = await prisma.scheduleOccurrence.findMany({
    where: { status: 'PENDING', scheduledFor: { gt: now, lte: horizon }, upcomingNotifiedAt: null },
    include: { schedule: { select: { userId: true, title: true, notifyBeforeHours: true } } },
    take: 100,
  });
  for (const occurrence of occurrences) {
    await notify({
      userId: occurrence.schedule.userId,
      type: 'PAYMENT_UPCOMING',
      title: 'Payment due soon',
      message: `"${occurrence.schedule.title}" is scheduled for ${occurrence.scheduledFor.toISOString()}.`,
      data: { occurrenceId: occurrence.id, scheduleId: occurrence.scheduleId },
    });
    await prisma.scheduleOccurrence.update({
      where: { id: occurrence.id },
      data: { upcomingNotifiedAt: now },
    });
  }
}

let running = false;

/** One scheduler tick. Safe to run from multiple processes concurrently. */
export async function runSchedulerOnce(): Promise<{ claimed: number; skipped: boolean }> {
  const state = await clock.state();
  if (state.pauseWorker) {
    await logExecution('WARN', 'Scheduler tick skipped: worker paused by simulation', {}, workerId);
    return { claimed: 0, skipped: true };
  }
  if (running) return { claimed: 0, skipped: true };
  running = true;
  try {
    const now = await clock.now();
    await materializeDueSchedules(now);
    await recoverStaleLeases(now);
    await notifyUpcoming(now);
    const claimed = await claimDueOccurrences(now, env.WORKER_BATCH_SIZE);
    for (const occurrence of claimed) await processOccurrence(occurrence);
    if (claimed.length > 0) {
      await logExecution('INFO', `Scheduler claimed ${claimed.length} occurrences`, { ids: claimed.map((c) => c.id) }, workerId);
    }
    return { claimed: claimed.length, skipped: false };
  } finally {
    running = false;
  }
}

let timer: NodeJS.Timeout | null = null;

export async function startWorker(): Promise<void> {
  if (env.USE_BULLMQ === 'true') {
    try {
      const { Queue, Worker: BullWorker } = await import('bullmq');
      const IORedis = (await import('ioredis')).default;
      const connection = new IORedis(env.REDIS_URL, { maxRetriesPerRequest: null, lazyConnect: true });
      const queue = new Queue('scheduler-tick', { connection });
      new BullWorker(
        'scheduler-tick',
        async () => {
          await runSchedulerOnce();
        },
        { connection, concurrency: 1 },
      );
      await queue.add('tick', {}, { repeat: { every: env.WORKER_POLL_MS } });
      await logExecution('INFO', 'BullMQ scheduler adapter started', { redis: env.REDIS_URL }, workerId);
    } catch (error) {
      await logExecution('WARN', 'BullMQ unavailable, using database-backed scheduler', { error: String(error) }, workerId);
    }
  }
  timer = setInterval(() => {
    void runSchedulerOnce().catch((error) => console.error('[scheduler]', error));
  }, env.WORKER_POLL_MS);
  timer.unref?.();
  await logExecution('INFO', 'Database-backed scheduler started', { pollMs: env.WORKER_POLL_MS }, workerId);
}

export async function stopWorker(): Promise<void> {
  if (timer) clearInterval(timer);
  timer = null;
}
