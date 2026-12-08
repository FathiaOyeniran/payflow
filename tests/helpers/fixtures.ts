import { randomUUID } from 'node:crypto';
import type { AccountType, Category, Role, UserStatus } from '@prisma/client';
import { prisma } from '../../backend/src/db';
import { env } from '../../backend/src/config';
import { signToken, hashSecret } from '../../backend/src/auth/security';
import { clock } from '../../backend/src/clock';

export interface FixtureUser {
  id: string;
  email: string;
  fullName: string;
  role: Role;
  accountType: AccountType;
  status: UserStatus;
  walletId: string;
  password: string;
  pin: string;
}

export async function createUser(options: {
  role?: Role;
  accountType?: AccountType;
  status?: UserStatus;
  fullName?: string;
  balance?: bigint;
  password?: string;
  pin?: string;
} = {}): Promise<FixtureUser> {
  const suffix = randomUUID().slice(0, 8);
  const email = `test-${suffix}@example.test`;
  const password = options.password ?? 'Demo1234!';
  const pin = options.pin ?? '1234';
  const role = options.role ?? 'PAYER';
  const user = await prisma.user.create({
    data: {
      email,
      phone: `+23480${randomUUID().replace(/-/g, '').slice(0, 8)}`,
      fullName: options.fullName ?? `Test ${role}`,
      passwordHash: await hashSecret(password),
      pinHash: await hashSecret(pin),
      role,
      accountType: options.accountType ?? 'INDIVIDUAL',
      status: options.status ?? 'ACTIVE',
      emailVerifiedAt: new Date(),
      wallet: { create: { currency: 'NGN' } },
      limits: { create: {} },
    },
    include: { wallet: true },
  });
  if (options.balance && options.balance > 0n) {
    const { fundWallet } = await import('../../backend/src/payments/service');
    await fundWallet({ userId: user.id, amount: options.balance, method: 'MOCK' });
  }
  return {
    id: user.id,
    email: user.email,
    fullName: user.fullName,
    role,
    accountType: user.accountType,
    status: user.status,
    walletId: user.wallet!.id,
    password,
    pin,
  };
}

export async function createBeneficiary(options: {
  userId: string;
  walletUserId?: string | null;
  name?: string;
  category?: Category;
  accountNumber?: string;
  bankCode?: string;
}) {
  return prisma.beneficiary.create({
    data: {
      userId: options.userId,
      walletUserId: options.walletUserId ?? null,
      name: options.name ?? 'Test Beneficiary',
      category: options.category ?? 'OTHER',
      accountNumber: options.accountNumber ?? '0000000000',
      bankCode: options.bankCode ?? '058',
      bankName: 'Test Bank',
      verificationStatus: 'VERIFIED',
      verifiedAt: await clock.now(),
    },
  });
}

export function authCookie(user: Pick<FixtureUser, 'id' | 'email' | 'role' | 'accountType' | 'fullName'>): string {
  const token = signToken({
    sub: user.id,
    email: user.email,
    role: user.role,
    accountType: user.accountType,
    fullName: user.fullName,
  });
  return `${env.COOKIE_NAME}=${token}`;
}

export async function createBusinessWithMembers(ownerId: string, approverId: string) {
  const business = await prisma.business.create({
    data: {
      name: `Test Payroll ${randomUUID().slice(0, 6)}`,
      ownerId,
      members: {
        create: [
          { userId: ownerId, role: 'OWNER' },
          { userId: approverId, role: 'APPROVER' },
        ],
      },
    },
  });
  return business;
}

export async function resetClock(): Promise<void> {
  await clock.reset();
}

export async function walletBalance(userId: string) {
  const wallet = await prisma.wallet.findUniqueOrThrow({ where: { userId } });
  return { available: wallet.availableBalance, reserved: wallet.reservedBalance, walletId: wallet.id };
}
