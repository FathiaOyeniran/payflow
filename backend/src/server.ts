import 'dotenv/config';
import { env } from './config';
import { prisma } from './db';
import { createApp } from './app';
import { startWorker, stopWorker } from './scheduling/worker';
import { logExecution } from './notifications/service';

async function main() {
  const app = await createApp();
  const server = app.listen(env.PORT, () => {
    console.log(`API listening on http://localhost:${env.PORT} (simulated payments, no real money)`);
  });
  // Start the scheduler after listening so a slow/unreachable Redis can
  // never delay or prevent the API from serving; startWorker falls back
  // to the database-backed poller if BullMQ is unavailable.
  void startWorker().catch((error) => console.error('[scheduler] failed to start worker', error));
  const shutdown = async () => {
    await stopWorker();
    server.close();
    await logExecution('INFO', 'API server stopped');
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch((error) => {
  console.error('Failed to start API', error);
  process.exit(1);
});
