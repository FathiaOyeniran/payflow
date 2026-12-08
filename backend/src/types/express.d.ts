import type { AccountType, Role } from '@prisma/client';

declare global {
  namespace Express {
    interface AuthUser {
      id: string;
      email: string;
      fullName: string;
      role: Role;
      accountType: AccountType;
      businessId?: string | null;
    }
    interface Request {
      user?: AuthUser;
    }
  }
}

export {};
