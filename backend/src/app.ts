import 'dotenv/config';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import path from 'node:path';
import fs from 'node:fs';
import { env } from './config';
import { fail } from './http';
import { authRouter } from './auth/routes';
import { walletRouter } from './routes/wallet';
import { transfersRouter } from './routes/transfers';
import { schedulesRouter } from './routes/schedules';
import { installmentsRouter } from './installments/routes';
import { beneficiariesRouter } from './beneficiaries/routes';
import { bulkRouter } from './bulk/routes';
import { transactionsRouter } from './routes/transactions';
import { payeeRouter } from './routes/payee';
import { adminRouter } from './routes/admin';
import { notificationsRouter } from './routes/notifications';
import { devRouter } from './routes/dev';
import { webhooksRouter } from './providers/routes';
import { seedLedgerAccounts } from './ledger/service';

export async function createApp() {
  await seedLedgerAccounts();
  const app = express();
  app.set('json replacer', (_key: string, value: unknown) => (typeof value === 'bigint' ? value.toString() : value));
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(
    cors({
      origin: env.WEB_BASE_URL.split(',').map((origin) => origin.trim()),
      credentials: true,
    }),
  );
  app.use(express.json({
    limit: '3mb',
    verify: (req, _res, buffer) => {
      (req as express.Request & { rawBody?: string }).rawBody = buffer.toString('utf8');
    },
  }));
  app.use(cookieParser());
  app.use(
    rateLimit({
      windowMs: 60_000,
      limit: env.NODE_ENV === 'test' ? 10_000 : 300,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      skip: (req) => req.path.startsWith('/api/webhooks/'),
    }),
  );

  app.get('/health', (_req, res) => res.json({ success: true, status: 'ok', simulated: true }));

  app.use('/api/auth', authRouter);
  app.use('/api/wallet', walletRouter);
  app.use('/api/transfers', transfersRouter);
  app.use('/api/schedules', schedulesRouter);
  app.use('/api/installments', installmentsRouter);
  app.use('/api/beneficiaries', beneficiariesRouter);
  app.use('/api/bulk-payments', bulkRouter);
  app.use('/api/transactions', transactionsRouter);
  app.use('/api/payee', payeeRouter);
  app.use('/api/admin', adminRouter);
  app.use('/api/notifications', notificationsRouter);
  app.use('/api/dev', devRouter);
  app.use('/api/webhooks', webhooksRouter);

  const webDist = path.resolve(process.cwd(), 'dist/web');
  if (fs.existsSync(webDist)) {
    app.use(express.static(webDist));
    app.get('*', (_req, res) => res.sendFile(path.join(webDist, 'index.html')));
  }

  app.use((_req, res) => res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Endpoint not found' } }));
  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    fail(res, error);
  });
  return app;
}
