import 'dotenv/config';
import { PrismaClient, type Category } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { DateTime } from 'luxon';
import { prisma } from '../backend/src/db';
import { clock } from '../backend/src/clock';
import { creditWallet, seedLedgerAccounts } from '../backend/src/ledger/service';
import { createTransfer, getOrCreateWallet } from '../backend/src/payments/service';
import { createSchedule } from '../backend/src/scheduling/service';
import { notify, logExecution } from '../backend/src/notifications/service';

const PASSWORD = 'Demo1234!';
const PIN = '1234';

async function reset() {
  await prisma.reconciliationRecord.deleteMany();
  await prisma.reconciliationRun.deleteMany();
  await prisma.webhookEvent.deleteMany();
  await prisma.providerTransaction.deleteMany();
  await prisma.ledgerEntry.deleteMany();
  await prisma.ledgerTransaction.deleteMany();
  await prisma.receipt.deleteMany();
  await prisma.payment.deleteMany();
  await prisma.scheduleOccurrence.deleteMany();
  await prisma.installment.deleteMany();
  await prisma.installmentPlan.deleteMany();
  await prisma.paymentSchedule.deleteMany();
  await prisma.bulkPaymentItem.deleteMany();
  await prisma.approval.deleteMany();
  await prisma.bulkPaymentBatch.deleteMany();
  await prisma.notification.deleteMany();
  await prisma.auditLog.deleteMany();
  await prisma.userToken.deleteMany();
  await prisma.transactionLimit.deleteMany();
  await prisma.beneficiary.deleteMany();
  await prisma.bankAccount.deleteMany();
  await prisma.walletAccount.deleteMany();
  await prisma.ledgerAccount.deleteMany();
  await prisma.wallet.deleteMany();
  await prisma.businessMember.deleteMany();
  await prisma.business.deleteMany();
  await prisma.user.deleteMany();
  await prisma.executionLog.deleteMany();
  await prisma.simulationState.deleteMany();
}

async function createUser(data: {
  email: string;
  fullName: string;
  phone: string;
  role: 'PAYER' | 'PAYEE' | 'APPROVER' | 'ADMIN';
  accountType?: 'INDIVIDUAL' | 'BUSINESS';
}) {
  return prisma.user.create({
    data: {
      email: data.email,
      fullName: data.fullName,
      phone: data.phone,
      passwordHash: await bcrypt.hash(PASSWORD, 10),
      pinHash: await bcrypt.hash(PIN, 10),
      role: data.role,
      accountType: data.accountType ?? 'INDIVIDUAL',
      status: 'ACTIVE',
      emailVerifiedAt: new Date(),
      notificationPreferences: { inApp: true, email: true, sms: false, upcomingPayments: true },
      wallet: { create: { currency: 'NGN' } },
      limits: {
        create: {
          perTransaction: 10_000_000_00n,
          dailyLimit: 50_000_000_00n,
          monthlyLimit: 200_000_000_00n,
        },
      },
    },
  });
}

async function fund(userId: string, amount: bigint, reference: string) {
  const wallet = await getOrCreateWallet(userId);
  await creditWallet({
    walletId: wallet.id,
    amount,
    reference: `FUND:${reference}`,
    description: 'Demo wallet funding',
  });
}

async function makeBeneficiary(
  userId: string,
  data: {
    name: string;
    category: Category;
    label?: string;
    walletUserId?: string;
    accountNumber?: string;
    bankCode?: string;
    bankName?: string;
  },
) {
  return prisma.beneficiary.create({
    data: {
      userId,
      name: data.name,
      category: data.category,
      label: data.label,
      walletUserId: data.walletUserId,
      accountNumber: data.accountNumber,
      bankCode: data.bankCode,
      bankName: data.bankName ?? (data.walletUserId ? 'Platform Wallet' : 'Demo Bank'),
      verificationStatus: 'VERIFIED',
      verifiedAt: await clock.now(),
    },
  });
}

async function main() {
  console.log('Seeding simulated demo data...');
  await reset();
  await seedLedgerAccounts();
  await clock.reset();

  const payer = await createUser({ email: 'payer@demo.spp.local', fullName: 'Ada Okafor', phone: '+2348010000001', role: 'PAYER' });
  const businessUser = await createUser({
    email: 'business@demo.spp.local',
    fullName: 'Bluebird Studios Ltd',
    phone: '+2348010000002',
    role: 'PAYER',
    accountType: 'BUSINESS',
  });
  const payee = await createUser({ email: 'payee@demo.spp.local', fullName: 'Chidi Balogun', phone: '+2348010000003', role: 'PAYEE' });
  const approver = await createUser({ email: 'approver@demo.spp.local', fullName: 'Ifeoma Nwosu', phone: '+2348010000004', role: 'APPROVER' });
  await createUser({ email: 'admin@demo.spp.local', fullName: 'Platform Administrator', phone: '+2348010000005', role: 'ADMIN' });

  const business = await prisma.business.create({
    data: {
      name: 'Bluebird Studios Ltd',
      ownerId: businessUser.id,
      members: {
        create: [
          { userId: businessUser.id, role: 'OWNER' },
          { userId: approver.id, role: 'APPROVER' },
        ],
      },
    },
  });

  await fund(payer.id, 2_500_000_00n, 'SEED-PAYER');
  await fund(businessUser.id, 5_000_000_00n, 'SEED-BUSINESS');
  await fund(payee.id, 850_000_00n, 'SEED-PAYEE');

  const payeeBeneficiary = await makeBeneficiary(payer.id, {
    name: 'Chidi Balogun',
    category: 'FAMILY',
    label: 'Family support',
    walletUserId: payee.id,
  });
  const landlord = await makeBeneficiary(payer.id, {
    name: 'Haven Estate Ltd',
    category: 'RENT',
    label: 'Landlord',
    accountNumber: '0123456789',
    bankCode: '058',
    bankName: 'GTBank',
  });
  const utility = await makeBeneficiary(payer.id, {
    name: 'Lagos Electric',
    category: 'BILLS',
    accountNumber: '0098765432',
    bankCode: '044',
    bankName: 'Access Bank',
  });
  const school = await makeBeneficiary(payer.id, {
    name: 'Greenfield Academy',
    category: 'SCHOOL_FEES',
    accountNumber: '0223344556',
    bankCode: '011',
    bankName: 'First Bank',
  });

  const businessPayee = await makeBeneficiary(businessUser.id, {
    name: 'Chidi Balogun',
    category: 'SALARY',
    walletUserId: payee.id,
    label: 'Payroll wallet',
  });
  const supplier = await makeBeneficiary(businessUser.id, {
    name: 'Prime Supplies Co.',
    category: 'SUPPLIERS',
    accountNumber: '0777888999',
    bankCode: '033',
    bankName: 'UBA',
  });
  await makeBeneficiary(payee.id, {
    name: 'Ada Okafor',
    category: 'FAMILY',
    walletUserId: payer.id,
  });

  const now = await clock.now();
  for (const input of [
    { beneficiaryId: payeeBeneficiary.id, amount: 45_000_00n, description: 'August family support', channel: 'INTERNAL' as const },
    { beneficiaryId: landlord.id, amount: 250_000_00n, description: 'August rent', channel: 'MOCK' as const },
    { beneficiaryId: utility.id, amount: 18_500_00n, description: 'Electricity bill', channel: 'MOCK' as const },
    { beneficiaryId: businessPayee.id, amount: 320_000_00n, description: 'July salary', channel: 'INTERNAL' as const },
    { beneficiaryId: supplier.id, amount: 175_000_00n, description: 'Supplier invoice', channel: 'MOCK' as const },
  ]) {
    const payerId = input.beneficiaryId === businessPayee.id || input.beneficiaryId === supplier.id ? businessUser.id : payer.id;
    await createTransfer({
      payerId,
      beneficiaryId: input.beneficiaryId,
      amount: input.amount,
      description: input.description,
      channel: input.channel,
      pinVerified: true,
    });
  }

  const nextMonth = DateTime.fromJSDate(now).plus({ months: 1 }).set({ day: 1, hour: 9, minute: 0, second: 0 }).toJSDate();
  await createSchedule({
    userId: payer.id,
    beneficiaryId: landlord.id,
    title: 'Monthly rent',
    description: 'Monthly rent payment',
    category: 'RENT',
    amount: 250_000_00n,
    frequency: 'MONTHLY',
    startDate: nextMonth,
    maxOccurrences: 12,
    timezone: 'Africa/Lagos',
  });
  await createSchedule({
    userId: payer.id,
    beneficiaryId: utility.id,
    title: 'Last Friday electricity',
    description: 'Utility bill on the last Friday of every month',
    category: 'BILLS',
    amount: 20_000_00n,
    frequency: 'LAST_FRIDAY',
    startDate: DateTime.fromJSDate(now).plus({ months: 1 }).toJSDate(),
    maxOccurrences: 6,
  });
  await createSchedule({
    userId: payer.id,
    beneficiaryId: school.id,
    title: 'School fees installment',
    description: 'Termly school fees',
    category: 'SCHOOL_FEES',
    amount: 60_000_00n,
    frequency: 'MONTHLY',
    startDate: DateTime.fromJSDate(now).plus({ weeks: 2 }).toJSDate(),
    maxOccurrences: 3,
  });

  // Installment plan: ₦600,000 rent split into six monthly parts.
  const plan = await prisma.installmentPlan.create({
    data: {
      payerId: payer.id,
      payeeId: payee.id,
      beneficiaryId: payeeBeneficiary.id,
      title: 'Annual rent installments',
      totalAmount: 600_000_00n,
      installmentAmount: 100_000_00n,
      count: 6,
      status: 'ACTIVE',
      frequency: 'MONTHLY',
      startDate: DateTime.fromJSDate(now).plus({ months: 1 }).toJSDate(),
      endDate: DateTime.fromJSDate(now).plus({ months: 6 }).toJSDate(),
    },
  });
  for (let index = 0; index < 6; index += 1) {
    const date = DateTime.fromJSDate(now).plus({ months: index + 1 }).set({ hour: 9 }).toJSDate();
    const schedule = await createSchedule({
      userId: payer.id,
      beneficiaryId: payeeBeneficiary.id,
      title: `Annual rent installment ${index + 1}/6`,
      amount: 100_000_00n,
      frequency: 'ONE_TIME',
      startDate: date,
    });
    await prisma.installment.create({
      data: {
        planId: plan.id,
        index: index + 1,
        amount: 100_000_00n,
        dueDate: date,
        scheduleId: (schedule as { id: string }).id,
      },
    });
  }
  // paidCount stays 0: all six installments are future-dated and unpaid.

  // A pending payroll batch for the approver demo.
  const batch = await prisma.bulkPaymentBatch.create({
    data: {
      businessId: business.id,
      creatorId: businessUser.id,
      name: 'December payroll',
      status: 'PENDING_APPROVAL',
      itemCount: 3,
      totalAmount: 540_000_00n,
      submittedAt: now,
    },
  });
  const payrollBeneficiary = await makeBeneficiary(businessUser.id, {
    name: 'Tunde Adeyemi',
    category: 'SALARY',
    accountNumber: '0555666777',
    bankCode: '058',
    bankName: 'GTBank',
  });
  for (const [index, row] of [
    { name: 'Chidi Balogun', amount: 320_000_00n, beneficiaryId: businessPayee.id, accountNumber: '', bankCode: '' },
    { name: 'Tunde Adeyemi', amount: 120_000_00n, beneficiaryId: payrollBeneficiary.id, accountNumber: '0555666777', bankCode: '058' },
    { name: 'External Contractor', amount: 100_000_00n, beneficiaryId: supplier.id, accountNumber: '0777888999', bankCode: '033' },
  ].entries()) {
    await prisma.bulkPaymentItem.create({
      data: {
        batchId: batch.id,
        rowNumber: index + 2,
        beneficiaryId: row.beneficiaryId,
        recipientName: row.name,
        accountNumber: row.accountNumber || null,
        bankCode: row.bankCode || null,
        amount: row.amount,
      },
    });
  }
  await notify({
    userId: approver.id,
    type: 'BULK_APPROVAL_REQUIRED',
    title: 'Payroll approval required',
    message: 'December payroll is waiting for your approval.',
    data: { batchId: batch.id },
  });
  // Seeding fires real notifications (one per schedule/transfer), which
  // would leave demo accounts with a 9+ unread badge. Mark seeded ones
  // read, keeping the approver's actionable approval request and the
  // payer's two most recent notifications unread for demo realism.
  const payerNotifications = await prisma.notification.findMany({
    where: { userId: payer.id },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true },
  });
  const keepUnread = payerNotifications.slice(0, 2).map((notification) => notification.id);
  await prisma.notification.updateMany({
    where: { id: { notIn: keepUnread }, userId: { not: approver.id } },
    data: { readAt: now },
  });

  await logExecution('INFO', 'Demo seed completed', { users: 5, simulated: true });
  console.log('Seed complete. Demo accounts:');
  console.log('  payer@demo.spp.local / business@demo.spp.local / payee@demo.spp.local / approver@demo.spp.local / admin@demo.spp.local');
  console.log(`  password: ${PASSWORD}, PIN: ${PIN}`);
}

main()
  .catch((error) => {
    console.error('Seed failed', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });

// Keep the PrismaClient import explicit for type-aware tooling.
void PrismaClient;
