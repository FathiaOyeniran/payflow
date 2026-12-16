import { Router } from 'express';
import { z } from 'zod';
import type { AccountType } from '@prisma/client';
import { env } from '../config';
import { prisma } from '../db';
import { asyncRoute, created, ok } from '../http';
import { badRequest, forbidden, notFound, unauthorized } from '../errors';
import { notify } from '../notifications/service';
import { hashSecret, randomToken, setAuthCookie, signToken, clearAuthCookie, tokenHash, verifySecret } from './security';
import { requireAuth } from './middleware';

export const authRouter = Router();

const registerSchema = z.object({
  fullName: z.string().min(2).max(120),
  email: z.string().email(),
  phone: z.string().min(8).max(20),
  password: z.string().min(8).max(128),
  accountType: z.enum(['INDIVIDUAL', 'BUSINESS']).default('INDIVIDUAL'),
});

authRouter.post(
  '/register',
  asyncRoute(async (req, res) => {
    const input = registerSchema.parse(req.body);
    const existing = await prisma.user.findFirst({
      where: { OR: [{ email: input.email.toLowerCase() }, { phone: input.phone }] },
    });
    if (existing) throw badRequest('An account with this email or phone already exists');
    const user = await prisma.user.create({
      data: {
        fullName: input.fullName.trim(),
        email: input.email.toLowerCase().trim(),
        phone: input.phone.trim(),
        passwordHash: await hashSecret(input.password),
        accountType: input.accountType as AccountType,
        role: 'PAYER',
        status: 'PENDING_VERIFICATION',
        wallet: { create: { currency: 'NGN' } },
        limits: { create: {} },
      },
      select: { id: true, email: true, fullName: true, role: true, accountType: true, status: true },
    });
    const rawToken = randomToken(24);
    await prisma.userToken.create({
      data: {
        userId: user.id,
        type: 'EMAIL_VERIFICATION',
        tokenHash: tokenHash(rawToken),
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      },
    });
    await notify({
      userId: user.id,
      type: 'SYSTEM',
      title: 'Verify your email',
      message: 'Use the verification link or token sent to your email to activate your account.',
      data: { token: rawToken },
    });
    const token = signToken({
      sub: user.id,
      email: user.email,
      role: user.role,
      accountType: user.accountType,
      fullName: user.fullName,
    });
    setAuthCookie(res, token);
    return created(res, { user, token, verificationToken: env.NODE_ENV === 'production' ? undefined : rawToken });
  }),
);

authRouter.post(
  '/login',
  asyncRoute(async (req, res) => {
    const input = z.object({ email: z.string().email(), password: z.string().min(1) }).parse(req.body);
    const user = await prisma.user.findUnique({ where: { email: input.email.toLowerCase().trim() } });
    if (!user || !(await verifySecret(input.password, user.passwordHash))) throw unauthorized('Invalid email or password');
    if (user.lockedUntil && user.lockedUntil.getTime() > Date.now()) {
      throw forbidden('Account temporarily locked. Try again later.');
    }
    if (user.status === 'SUSPENDED') throw forbidden('This account has been suspended');
    await prisma.user.update({ where: { id: user.id }, data: { failedLoginAttempts: 0 } });
    const business = await prisma.businessMember.findFirst({ where: { userId: user.id }, select: { businessId: true } });
    const token = signToken({
      sub: user.id,
      email: user.email,
      role: user.role,
      accountType: user.accountType,
      fullName: user.fullName,
      businessId: business?.businessId ?? null,
    });
    setAuthCookie(res, token);
    return ok(res, {
      user: {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        role: user.role,
        accountType: user.accountType,
        status: user.status,
        hasPin: Boolean(user.pinHash),
      },
      token,
    });
  }),
);

authRouter.post('/logout', asyncRoute(async (_req, res) => {
  clearAuthCookie(res);
  return ok(res, { loggedOut: true });
}));

authRouter.get(
  '/me',
  requireAuth,
  asyncRoute(async (req, res) => {
    const user = await prisma.user.findUnique({
      where: { id: req.user!.id },
      select: {
        id: true,
        email: true,
        phone: true,
        fullName: true,
        role: true,
        accountType: true,
        status: true,
        emailVerifiedAt: true,
        createdAt: true,
      },
    });
    if (!user) throw notFound('User not found');
    const [pinUser, membership] = await Promise.all([
      prisma.user.findUnique({ where: { id: user.id }, select: { pinHash: true } }),
      prisma.businessMember.findFirst({
        where: { userId: user.id },
        include: { business: { select: { id: true, name: true } } },
      }),
    ]);
    const hasPin = Boolean(pinUser?.pinHash);
    return ok(res, {
      ...user,
      hasPin,
      business: membership ? { id: membership.business.id, name: membership.business.name, role: membership.role } : null,
    });
  }),
);

authRouter.post(
  '/verify-email',
  asyncRoute(async (req, res) => {
    const { token } = z.object({ token: z.string().min(10) }).parse(req.body);
    const record = await prisma.userToken.findUnique({ where: { tokenHash: tokenHash(token) } });
    if (!record || record.type !== 'EMAIL_VERIFICATION' || record.usedAt || record.expiresAt < new Date()) {
      throw badRequest('Invalid or expired verification token');
    }
    const user = await prisma.user.update({
      where: { id: record.userId },
      data: { status: 'ACTIVE', emailVerifiedAt: new Date() },
      select: { id: true, email: true, status: true },
    });
    await prisma.userToken.update({ where: { id: record.id }, data: { usedAt: new Date() } });
    await notify({ userId: user.id, type: 'SYSTEM', title: 'Email verified', message: 'Your account is now active.' });
    return ok(res, user);
  }),
);

authRouter.post(
  '/forgot-password',
  asyncRoute(async (req, res) => {
    const { email } = z.object({ email: z.string().email() }).parse(req.body);
    const user = await prisma.user.findUnique({ where: { email: email.toLowerCase().trim() } });
    if (user) {
      const rawToken = randomToken(24);
      await prisma.userToken.create({
        data: {
          userId: user.id,
          type: 'PASSWORD_RESET',
          tokenHash: tokenHash(rawToken),
          expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        },
      });
      await notify({
        userId: user.id,
        type: 'SECURITY_ALERT',
        title: 'Password reset requested',
        message: 'A password reset was requested for your account.',
      });
      // Never hand the reset token to the unauthenticated caller in
      // production (account takeover); it is only echoed back outside
      // production for local/demo use, matching registration above.
      return ok(res, {
        message: 'If the account exists, a reset token has been issued.',
        resetToken: env.NODE_ENV === 'production' ? undefined : rawToken,
      });
    }
    return ok(res, { message: 'If the account exists, a reset token has been issued.' });
  }),
);

authRouter.post(
  '/reset-password',
  asyncRoute(async (req, res) => {
    const input = z.object({ token: z.string().min(10), password: z.string().min(8) }).parse(req.body);
    const record = await prisma.userToken.findUnique({ where: { tokenHash: tokenHash(input.token) } });
    if (!record || record.type !== 'PASSWORD_RESET' || record.usedAt || record.expiresAt < new Date()) {
      throw badRequest('Invalid or expired reset token');
    }
    await prisma.user.update({
      where: { id: record.userId },
      data: { passwordHash: await hashSecret(input.password), failedLoginAttempts: 0, lockedUntil: null },
    });
    await prisma.userToken.update({ where: { id: record.id }, data: { usedAt: new Date() } });
    return ok(res, { message: 'Password updated successfully' });
  }),
);

authRouter.post(
  '/pin',
  requireAuth,
  asyncRoute(async (req, res) => {
    const { pin, confirmation } = z
      .object({ pin: z.string().regex(/^\d{4,6}$/), confirmation: z.string().regex(/^\d{4,6}$/) })
      .parse(req.body);
    if (pin !== confirmation) throw badRequest('PIN confirmation does not match');
    await prisma.user.update({ where: { id: req.user!.id }, data: { pinHash: await hashSecret(pin) } });
    await notify({
      userId: req.user!.id,
      type: 'SECURITY_ALERT',
      title: 'Transaction PIN updated',
      message: 'Your transaction PIN was changed. Contact support if this was not you.',
    });
    return ok(res, { message: 'Transaction PIN saved' });
  }),
);

authRouter.post(
  '/pin/verify',
  requireAuth,
  asyncRoute(async (req, res) => {
    const { pin } = z.object({ pin: z.string().min(4) }).parse(req.body);
    const user = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.id }, select: { pinHash: true } });
    if (!(await verifySecret(pin, user.pinHash))) throw forbidden('Invalid transaction PIN');
    return ok(res, { verified: true });
  }),
);

authRouter.get(
  '/demo-accounts',
  asyncRoute(async (_req, res) => {
    if (env.NODE_ENV === 'production') throw notFound();
    const users = await prisma.user.findMany({
      where: { email: { endsWith: '@demo.spp.local' } },
      select: { id: true, email: true, fullName: true, role: true, accountType: true },
      orderBy: { email: 'asc' },
    });
    return ok(res, users.map((user) => ({ ...user, password: 'Demo1234!', pin: '1234' })));
  }),
);
