import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.string().default('development'),
  PORT: z.coerce.number().default(4000),
  DATABASE_URL: z.string().default('postgresql://postgres:postgres@localhost:5432/payroll?schema=public'),
  JWT_SECRET: z.string().default('dev-only-jwt-secret-change-in-production'),
  JWT_EXPIRES_IN: z.string().default('7d'),
  COOKIE_NAME: z.string().default('spp_token'),
  COOKIE_SECURE: z.string().default('false'),
  WEBHOOK_SECRET_PAYSTACK: z.string().default('dev-paystack-secret'),
  WEBHOOK_SECRET_FLUTTERWAVE: z.string().default('dev-flutterwave-secret'),
  REDIS_URL: z.string().default('redis://localhost:6379'),
  USE_BULLMQ: z.string().default('false'),
  WORKER_POLL_MS: z.coerce.number().default(1000),
  WORKER_BATCH_SIZE: z.coerce.number().default(20),
  LEASE_SECONDS: z.coerce.number().default(60),
  CLOCK_LOOKAHEAD_HOURS: z.coerce.number().default(48),
  MAX_RETRIES: z.coerce.number().default(3),
  FEE_PERCENT: z.coerce.number().default(0),
  WEB_BASE_URL: z.string().default('http://localhost:5173'),
});

export const env = envSchema.parse(process.env);
export const isProduction = env.NODE_ENV === 'production';

export const MONEY = {
  CURRENCY: 'NGN',
  ZERO: 0n,
} as const;
