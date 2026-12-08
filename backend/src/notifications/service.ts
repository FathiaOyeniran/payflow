import type { NotificationType, Prisma } from '@prisma/client';
import { prisma } from '../db';

export interface NotifyInput {
  userId: string;
  type: NotificationType;
  title: string;
  message: string;
  data?: Prisma.InputJsonValue;
}

export async function notify(input: NotifyInput) {
  return prisma.notification.create({
    data: {
      userId: input.userId,
      type: input.type,
      title: input.title,
      message: input.message,
      data: input.data,
    },
  });
}

export async function notifyMany(userIds: string[], input: Omit<NotifyInput, 'userId'>) {
  if (userIds.length === 0) return [];
  return prisma.notification.createMany({
    data: Array.from(new Set(userIds)).map((userId) => ({ userId, ...input })),
  });
}

export async function notifyBusinessApprovers(businessId: string, input: Omit<NotifyInput, 'userId'>) {
  const members = await prisma.businessMember.findMany({
    where: { businessId, role: { in: ['OWNER', 'APPROVER'] } },
    select: { userId: true },
  });
  return notifyMany(
    members.map((member) => member.userId),
    input,
  );
}

export async function audit(input: {
  actorId?: string | null;
  action: string;
  entityType: string;
  entityId?: string;
  metadata?: Prisma.InputJsonValue;
  ip?: string;
  userAgent?: string;
}) {
  return prisma.auditLog.create({ data: input });
}

export async function logExecution(level: string, message: string, context?: Prisma.InputJsonValue, workerId?: string) {
  return prisma.executionLog.create({ data: { level, message, context, workerId } });
}
