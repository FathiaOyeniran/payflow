import { afterEach, describe, expect, it } from 'vitest';
import { startWorker, stopWorker } from '../../backend/src/scheduling/worker';

// Regression test: with USE_BULLMQ=true and Redis unreachable, startup used
// to crash the whole API with an unhandled ioredis error. It must instead
// fall back to the database-backed poller. Port 6399 is expected to be
// closed; the short connect timeout keeps the test fast either way.
describe('BullMQ startup fallback', () => {
  afterEach(async () => {
    await stopWorker();
  });

  it('falls back to the polling scheduler when Redis is unreachable', async () => {
    const result = await startWorker({
      useBullmq: true,
      redisUrl: 'redis://127.0.0.1:6399',
      pollMs: 60_000,
      connectTimeoutMs: 1_000,
    });
    expect(result.driver).toBe('polling');
  });

  it('uses the polling scheduler when BullMQ is disabled', async () => {
    const result = await startWorker({ useBullmq: false, pollMs: 60_000 });
    expect(result.driver).toBe('polling');
  });

  it('stopWorker is safe to call repeatedly', async () => {
    await startWorker({ useBullmq: false, pollMs: 60_000 });
    await stopWorker();
    await expect(stopWorker()).resolves.toBeUndefined();
  });
});
