import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../db';
import { asyncRoute, ok, paginate, paginationFrom } from '../http';
import { requireAuth } from '../auth/middleware';

export const notificationsRouter = Router();
notificationsRouter.use(requireAuth);

notificationsRouter.get(
  '/',
  asyncRoute(async (req, res) => {
    const { page, pageSize, skip } = paginationFrom(req.query as Record<string, unknown>);
    const unreadOnly = req.query.unread === 'true';
    const where = { userId: req.user!.id, ...(unreadOnly ? { readAt: null } : {}) };
    const [items, total, unread] = await Promise.all([
      prisma.notification.findMany({ where, skip, take: pageSize, orderBy: { createdAt: 'desc' } }),
      prisma.notification.count({ where }),
      prisma.notification.count({ where: { userId: req.user!.id, readAt: null } }),
    ]);
    return ok(res, { items, unread }, paginate(total, page, pageSize));
  }),
);

notificationsRouter.post(
  '/:id/read',
  asyncRoute(async (req, res) => {
    const notification = await prisma.notification.update({
      where: { id: req.params.id },
      data: { readAt: new Date() },
    });
    return ok(res, notification);
  }),
);

notificationsRouter.post(
  '/read-all',
  asyncRoute(async (req, res) => {
    const result = await prisma.notification.updateMany({ where: { userId: req.user!.id, readAt: null }, data: { readAt: new Date() } });
    return ok(res, { updated: result.count });
  }),
);

notificationsRouter.get(
  '/preferences',
  asyncRoute(async (req, res) => {
    const user = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.id }, select: { notificationPreferences: true } });
    return ok(res, user.notificationPreferences);
  }),
);

notificationsRouter.patch(
  '/preferences',
  asyncRoute(async (req, res) => {
    const preferences = z
      .object({
        email: z.boolean().optional(),
        sms: z.boolean().optional(),
        inApp: z.boolean().optional(),
        upcomingPayments: z.boolean().optional(),
      })
      .parse(req.body);
    const user = await prisma.user.update({
      where: { id: req.user!.id },
      data: { notificationPreferences: preferences as never },
      select: { notificationPreferences: true },
    });
    return ok(res, user.notificationPreferences);
  }),
);
