import { defineConfig } from 'prisma/config';

// Prisma skips its own .env loading when a config file is present, so load
// it here (no-op when .env is absent, e.g. in CI with real env vars set).
try {
  process.loadEnvFile();
} catch {
  // No .env file; rely on the ambient environment.
}

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    seed: 'tsx prisma/seed.ts',
  },
});
