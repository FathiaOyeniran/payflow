import type { NextFunction, Request, Response } from 'express';
import type { Role } from '@prisma/client';
import { env } from '../config';
import { prisma } from '../db';
import { forbidden, unauthorized } from '../errors';
import { verifyToken } from './security';

export async function requireAuth(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    const header = req.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice(7) : (req.cookies?.[env.COOKIE_NAME] as string | undefined);
    if (!token) throw unauthorized();
    const payload = verifyToken(token);
    const user = await prisma.user.findUnique({
      where: { id: payload.sub },
      select: { id: true, email: true, fullName: true, role: true, accountType: true, status: true },
    });
    if (!user) throw unauthorized('Your account no longer exists');
    if (user.status === 'SUSPENDED') throw forbidden('This account has been suspended');
    req.user = {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      role: user.role,
      accountType: user.accountType,
    };
    next();
  } catch (error) {
    next(error instanceof Error && error.name === 'JsonWebTokenError' ? unauthorized('Invalid session') : error);
  }
}

export function requireRole(...roles: Role[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) return next(unauthorized());
    if (!roles.includes(req.user.role)) return next(forbidden());
    next();
  };
}

export function requireBusinessRole(...roles: string[]) {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user) throw unauthorized();
      if (req.user.role === 'ADMIN') return next();
      const businessId = (req.query.businessId as string | undefined) ?? (req.body?.businessId as string | undefined);
      const membership = await prisma.businessMember.findFirst({
        where: {
          userId: req.user.id,
          ...(businessId ? { businessId } : {}),
          ...(roles.length ? { role: { in: roles as never[] } } : {}),
        },
      });
      if (!membership) throw forbidden('Business membership required');
      req.user.businessId = membership.businessId;
      next();
    } catch (error) {
      next(error);
    }
  };
}

export async function requirePin(req: Request, userId: string, pin: string): Promise<void> {
  const { verifySecret } = await import('./security');
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { pinHash: true } });
  if (!user?.pinHash || !(await verifySecret(pin, user.pinHash))) {
    throw forbidden('Invalid transaction PIN');
  }
}
