import { prisma } from '../backend/src/db';

async function main() {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    try {
      await prisma.$queryRaw`SELECT 1`;
      console.log('Database is accepting queries');
      await prisma.$disconnect();
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  throw new Error('Database did not accept queries within 60 seconds');
}

void main().catch(async (error) => {
  console.error(error);
  await prisma.$disconnect();
  process.exit(1);
});
