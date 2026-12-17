import crypto from 'node:crypto';
import type { Payment, Prisma, ScheduleOccurrence, PaymentSchedule } from '@prisma/client';
import type { Queue, Worker as BullWorker } from 'bullmq';
import type IORedis from 'ioredis';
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
let queue: Queue | null = null;
let bullWorker: BullWorker | null = null;
let connections: IORedis[] = [];
let activeDriver: 'bullmq' | 'polling' | null = null;
let stopping = false;

export interface StartWorkerOptions {
  /** Defaults to env.USE_BULLMQ === 'true'. */
  useBullmq?: boolean;
  /** Defaults to env.REDIS_URL. */
  redisUrl?: string;
  /** Defaults to env.WORKER_POLL_MS. */
  pollMs?: number;
  /** How long to wait for Redis at startup before falling back. Default 3000. */
  connectTimeoutMs?: number;
}

/** logExecution writes to the DB; a logging failure must never crash startup. */
async function safeLog(level: 'INFO' | 'WARN', message: string, data: Prisma.InputJsonObject) {
  console.log(`[scheduler] ${message}`, data);
  try {
    await logExecution(level, message, data, workerId);
  } catch (error) {
    console.error('[scheduler] failed to record execution log', error);
  }
}

function startPoller(pollMs: number) {
  if (timer) return;
  timer = setInterval(() => {
    void runSchedulerOnce().catch((error) => console.error('[scheduler]', error));
  }, pollMs);
  timer.unref?.();
}

function stopPoller() {
  if (timer) clearInterval(timer);
  timer = null;
}

async function closeBullMq() {
  const workerToClose = bullWorker;
  const queueToClose = queue;
  const connectionsToClose = connections;
  bullWorker = null;
  queue = null;
  connections = [];
  // Close in dependency order; never let cleanup throw.
  await workerToClose?.close().catch(() => undefined);
  await queueToClose?.close().catch(() => undefined);
  for (const connection of connectionsToClose) {
    // disconnect() is immediate; quit() would wait on a dead Redis.
    connection.disconnect();
  }
}

/**
 * Try to start the BullMQ driver. Returns true only once Redis is reachable,
 * the queue/worker are ready, and the repeatable tick is registered.
 * Any failure cleans up after itself and returns false so the caller can
 * fall back to the database-backed poller. Redis errors are handled on
 * every connection/queue/worker so they can never crash the process
 * (an unhandled ioredis 'error' event previously took the API down).
 */
async function tryStartBullMq(redisUrl: string, pollMs: number, connectTimeoutMs: number): Promise<boolean> {
  try {
    const { Queue: BullQueue, Worker: BullWorkerCtor } = await import('bullmq');
    const IORedisCtor = (await import('ioredis')).default;
    // BullMQ requires separate connections for Queue and Worker (the worker
    // issues blocking commands), maxRetriesPerRequest: null, and no ready
    // check. lazyConnect lets us attach error handlers before connecting.
    const options = {
      maxRetriesPerRequest: null,
      enableReadyCheck: false,
      lazyConnect: true,
      connectTimeout: connectTimeoutMs,
      retryStrategy: (times: number) => Math.min(times * 200, 2000),
    } as const;
    const queueConnection = new IORedisCtor(redisUrl, options);
    const workerConnection = new IORedisCtor(redisUrl, options);
    connections = [queueConnection, workerConnection];
    for (const [label, connection] of [
      ['queue', queueConnection],
      ['worker', workerConnection],
    ] as const) {
      connection.on('error', (error) => {
        console.error(`[scheduler] Redis ${label} connection error`, error);
        // If Redis drops after a successful start, keep schedules moving
        // with the poller until the connection is ready again.
        if (!stopping && activeDriver === 'bullmq') startPoller(pollMs);
      });
      connection.on('ready', () => {
        if (!stopping && activeDriver === 'bullmq') stopPoller();
      });
    }

    let timeout: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        Promise.all([queueConnection.connect(), workerConnection.connect()]),
        new Promise<never>((_resolve, reject) => {
          timeout = setTimeout(
            () => reject(new Error(`Redis connection timed out after ${connectTimeoutMs}ms`)),
            connectTimeoutMs,
          );
          timeout.unref?.();
        }),
      ]);
    } finally {
      if (timeout) clearTimeout(timeout);
    }

    queue = new BullQueue('scheduler-tick', { connection: queueConnection });
    queue.on('error', (error) => console.error('[scheduler] BullMQ queue error', error));
    bullWorker = new BullWorkerCtor(
      'scheduler-tick',
      async () => {
        await runSchedulerOnce();
      },
      { connection: workerConnection, concurrency: 1 },
    );
    bullWorker.on('error', (error) => console.error('[scheduler] BullMQ worker error', error));
    bullWorker.on('failed', (_job, error) => console.error('[scheduler] BullMQ tick failed', error));

    await queue.waitUntilReady();
    await bullWorker.waitUntilReady();
    // Replace any repeatable tick left by a previous run (e.g. with a
    // different interval) so exactly one repeatable job exists.
    for (const job of await queue.getRepeatableJobs()) {
      await queue.removeRepeatableByKey(job.key);
    }
    await queue.add('tick', {}, { repeat: { every: pollMs } });
    return true;
  } catch (error) {
    await safeLog('WARN', 'BullMQ unavailable, using database-backed scheduler', { error: String(error) });
    await closeBullMq();
    return false;
  }
}

export async function startWorker(options: StartWorkerOptions = {}): Promise<{ driver: 'bullmq' | 'polling' }> {
  if (activeDriver) return { driver: activeDriver };
  stopping = false;
  const useBullmq = options.useBullmq ?? env.USE_BULLMQ === 'true';
  const pollMs = options.pollMs ?? env.WORKER_POLL_MS;

  if (useBullmq) {
    const started = await tryStartBullMq(options.redisUrl ?? env.REDIS_URL, pollMs, options.connectTimeoutMs ?? 3000);
    if (started) {
      // BullMQ is the only scheduler driver; the poller stays off unless
      // Redis drops later (see the connection error handler above).
      activeDriver = 'bullmq';
      await safeLog('INFO', 'BullMQ scheduler adapter started', { redis: options.redisUrl ?? env.REDIS_URL });
      return { driver: activeDriver };
    }
  }

  startPoller(pollMs);
  activeDriver = 'polling';
  await safeLog('INFO', 'Database-backed scheduler started', { pollMs });
  return { driver: activeDriver };
}

export async function stopWorker(): Promise<void> {
  stopping = true;
  stopPoller();
  await closeBullMq();
  activeDriver = null;
}
