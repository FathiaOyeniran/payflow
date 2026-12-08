import 'dotenv/config';
import { env } from './config';
import { prisma } from './db';
import { createApp } from './app';
import { startWorker, stopWorker } from './scheduling/worker';
import { logExecution } from './notifications/service';

async function main() {
  const app = await createApp();
  await startWorker();
  const server = app.listen(env.PORT, () => {
    console.log(`API listening on http://localhost:${env.PORT} (simulated payments, no real money)`);
  });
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
