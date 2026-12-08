import { execFileSync } from 'node:child_process';
import dotenv from 'dotenv';

dotenv.config();

const source = process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:55432/payroll_test?schema=public';
const url = new URL(source);
const schema = process.env.TEST_SCHEMA ?? 'payroll_test_run';
url.searchParams.set('schema', schema);

const prismaArgs = [
  'prisma',
  'db',
  'push',
  '--schema',
  'prisma/schema.prisma',
  '--force-reset',
  '--accept-data-loss',
  '--skip-generate',
];
const command = process.platform === 'win32' ? 'cmd.exe' : 'npx';
const args = process.platform === 'win32' ? ['/c', ...prismaArgs] : prismaArgs;

console.log(`Preparing isolated test schema "${schema}"…`);
execFileSync(command, args, {
  stdio: 'inherit',
  env: { ...process.env, DATABASE_URL: url.toString() },
});
console.log('Test database ready.');
