import { PrismaClient } from '@prisma/client';
import { env } from './config';

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    log: env.NODE_ENV === 'test' ? [] : ['error', 'warn'],
    datasources: { db: { url: env.DATABASE_URL } },
  });

if (env.NODE_ENV !== 'production') globalForPrisma.prisma = prisma;

export async function disconnect(): Promise<void> {
  await prisma.$disconnect();
}
