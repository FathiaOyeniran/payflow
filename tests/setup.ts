import dotenv from 'dotenv';

dotenv.config();

const source = process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:55432/payroll_test?schema=public';
const url = new URL(source);
url.searchParams.set('schema', process.env.TEST_SCHEMA ?? 'payroll_test_run');
// Clock reads happen outside the wallet transaction on the same Prisma client,
// so a burst of concurrent retries needs extra pool capacity.
url.searchParams.set('connection_limit', '30');
url.searchParams.set('pool_timeout', '30');
process.env.DATABASE_URL = url.toString();
process.env.NODE_ENV = 'test';
process.env.WORKER_POLL_MS = '50';
process.env.USE_BULLMQ = 'false';

// Fail loudly rather than touching a production-shaped database by accident.
if (!/(test|_run)$/.test(url.searchParams.get('schema') ?? '')) {
  throw new Error(`Refusing to run tests against schema ${url.searchParams.get('schema')}`);
}
