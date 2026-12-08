/**
 * Local development helper: starts the embedded PostgreSQL cluster used when
 * Docker is unavailable. In normal development use `docker compose up -d`.
 */
import EmbeddedPostgres from 'embedded-postgres';
import path from 'node:path';
import fs from 'node:fs';

const dataDir = path.resolve(process.cwd(), '.tmp/pgdata');
const port = Number(process.env.DEV_DB_PORT ?? 55432);

async function main() {
  const pg = new EmbeddedPostgres({
    databaseDir: dataDir,
    user: 'postgres',
    password: 'postgres',
    port,
    persistent: true,
    autoRehydrateSymlinks: true,
  });
  if (!fs.existsSync(path.join(dataDir, 'PG_VERSION'))) await pg.initialise();
  await pg.start();
  try {
    await pg.createDatabase('payroll_test');
  } catch {
    // Database already exists.
  }
  console.log(`Embedded PostgreSQL ready on 127.0.0.1:${port} (database: payroll_test)`);
  process.on('SIGINT', async () => {
    await pg.stop();
    process.exit(0);
  });
  process.on('SIGTERM', async () => {
    await pg.stop();
    process.exit(0);
  });
  setInterval(() => undefined, 60_000);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
