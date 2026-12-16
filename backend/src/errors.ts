import { Prisma } from '@prisma/client';
import { ZodError } from 'zod';

export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const badRequest = (message: string, details?: unknown) => new AppError(400, 'BAD_REQUEST', message, details);
export const unauthorized = (message = 'Authentication required') => new AppError(401, 'UNAUTHORIZED', message);
export const forbidden = (message = 'You do not have permission to perform this action') =>
  new AppError(403, 'FORBIDDEN', message);
export const notFound = (message = 'Resource not found') => new AppError(404, 'NOT_FOUND', message);
export const conflict = (message: string, details?: unknown) => new AppError(409, 'CONFLICT', message, details);
export const tooMany = (message = 'Too many requests') => new AppError(429, 'RATE_LIMITED', message);

export function normalizeError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  if (error instanceof ZodError) {
    const first = error.issues[0];
    const field = first?.path.join('.');
    return badRequest(field ? `${field}: ${first.message}` : (first?.message ?? 'Invalid request'), error.issues);
  }
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === 'P2002') {
      const target = (error.meta?.target as string[] | undefined)?.join(', ') ?? 'record';
      return conflict(`A record with this ${target} already exists`);
    }
    if (error.code === 'P2025') return notFound('The requested record no longer exists');
    if (error.code === 'P2003') return badRequest('A related record does not exist or is no longer valid');
    return badRequest(`Database request failed (${error.code})`);
  }
  if (error instanceof Prisma.PrismaClientValidationError) return badRequest('Invalid database query');
  const message = error instanceof Error ? error.message : 'Unexpected error';
  return new AppError(500, 'INTERNAL_ERROR', message);
}
