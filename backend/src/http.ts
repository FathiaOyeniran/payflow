import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { normalizeError } from './errors';

export interface Pagination {
  [key: string]: unknown;
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export function ok<T>(res: Response, data: T, meta?: Record<string, unknown>): Response {
  return res.status(200).json({ success: true, data, ...(meta ? { meta } : {}) });
}

export function created<T>(res: Response, data: T): Response {
  return res.status(201).json({ success: true, data });
}

export function fail(res: Response, error: unknown): Response {
  const appError = normalizeError(error);
  if (appError.status >= 500) {
    console.error('[api-error]', error);
  }
  return res.status(appError.status).json({
    success: false,
    error: { code: appError.code, message: appError.message, details: appError.details },
  });
}

export const asyncRoute =
  (handler: (req: Request, res: Response, next: NextFunction) => Promise<unknown>): RequestHandler =>
  (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };

export function paginationFrom(query: Record<string, unknown>): { page: number; pageSize: number; skip: number } {
  const page = Math.max(1, Number(query.page ?? 1) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(query.pageSize ?? 20) || 20));
  return { page, pageSize, skip: (page - 1) * pageSize };
}

export function paginate(total: number, page: number, pageSize: number): Pagination {
  return { page, pageSize, total, totalPages: Math.ceil(total / pageSize) };
}
