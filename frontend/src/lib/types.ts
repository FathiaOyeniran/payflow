export type Role = 'PAYER' | 'PAYEE' | 'APPROVER' | 'ADMIN';
export type AccountType = 'INDIVIDUAL' | 'BUSINESS';

export interface User {
  id: string;
  email: string;
  fullName: string;
  phone?: string;
  role: Role;
  accountType: AccountType;
  status: string;
  hasPin?: boolean;
  business?: { id: string; name: string; role: string } | null;
  emailVerifiedAt?: string | null;
  createdAt?: string;
}

export interface DemoAccount extends User {
  password: string;
  pin: string;
}

export interface Wallet {
  id: string;
  userId: string;
  currency: string;
  availableBalance: string;
  reservedBalance: string;
  ledgerVerified: boolean;
  updatedAt: string;
}

export interface Beneficiary {
  id: string;
  userId: string;
  name: string;
  category: string;
  label?: string | null;
  walletUserId?: string | null;
  accountNumber?: string | null;
  bankCode?: string | null;
  bankName?: string | null;
  verificationStatus: string;
  verifiedAt?: string | null;
  createdAt: string;
}

export interface Schedule {
  id: string;
  userId: string;
  beneficiaryId: string;
  title: string;
  description?: string | null;
  category: string;
  amount: string;
  fee: string;
  currency: string;
  frequency: string;
  interval: number;
  customDays?: string | null;
  startDate: string;
  endDate?: string | null;
  nextRunAt?: string | null;
  maxOccurrences?: number | null;
  timezone: string;
  status: string;
  notifyBeforeHours: number;
  reserveFunds: boolean;
  completedPayments?: number;
  remainingPayments?: number;
  totalScheduled?: string;
  beneficiarySnapshot?: string | null;
  beneficiary?: Pick<Beneficiary, 'id' | 'name' | 'category'> & Partial<Beneficiary>;
  occurrences?: Occurrence[];
  _count?: { occurrences: number; payments?: number };
  createdAt: string;
}

export interface Occurrence {
  id: string;
  scheduleId: string;
  occurrenceIndex: number;
  scheduledFor: string;
  status: string;
  attempts: number;
  nextRetryAt?: string | null;
  lastError?: string | null;
}

export interface Payment {
  id: string;
  reference: string;
  payerId: string;
  payeeId?: string | null;
  beneficiaryId?: string | null;
  type: string;
  amount: string;
  fee: string;
  total: string;
  currency: string;
  status: string;
  channel: string;
  direction: string;
  description?: string | null;
  category: string;
  providerReference?: string | null;
  failureReason?: string | null;
  retryCount: number;
  createdAt: string;
  completedAt?: string | null;
  beneficiary?: { name?: string } | null;
  payer?: { fullName?: string } | null;
  payee?: { fullName?: string } | null;
  ledgerTransactions?: LedgerTransaction[];
  providerTransactions?: ProviderTransaction[];
}

export interface LedgerTransaction {
  id: string;
  reference: string;
  type: string;
  description?: string | null;
  occurredAt: string;
  entries: Array<{
    id: string;
    direction: string;
    amount: string;
    account: { code: string };
  }>;
}

export interface ProviderTransaction {
  id: string;
  provider: string;
  reference: string;
  providerReference?: string | null;
  status: string;
  amount: string;
  settledAt?: string | null;
}

export interface InstallmentPlan {
  id: string;
  title: string;
  totalAmount: string;
  installmentAmount: string;
  received?: string;
  outstanding?: string;
  progress?: number;
  count: number;
  paidCount: number;
  frequency: string;
  status: string;
  startDate: string;
  endDate?: string | null;
  nextExpectedDate?: string | null;
  beneficiary?: Pick<Beneficiary, 'id' | 'name' | 'category'>;
  installments?: Installment[];
  _count?: { installments: number };
}

export interface Installment {
  id: string;
  planId: string;
  index: number;
  amount: string;
  dueDate: string;
  scheduleId?: string | null;
  paidAt?: string | null;
  status: string;
}

export interface BulkBatch {
  id: string;
  businessId: string;
  creatorId: string;
  name: string;
  totalAmount: string;
  itemCount: number;
  status: string;
  submittedAt?: string | null;
  approvedAt?: string | null;
  createdAt: string;
  items?: BulkItem[];
  approvals?: Approval[];
  _count?: { items: number };
}

export interface BulkItem {
  id: string;
  rowNumber: number;
  recipientName: string;
  accountNumber?: string | null;
  bankCode?: string | null;
  amount: string;
  status: string;
  validationError?: string | null;
  paymentId?: string | null;
}

export interface Approval {
  id: string;
  approverId: string;
  decision: string;
  note?: string | null;
  createdAt: string;
}

export interface Notification {
  id: string;
  type: string;
  title: string;
  message: string;
  data?: string | null;
  readAt?: string | null;
  createdAt: string;
}

export interface NotificationPreferences {
  inApp: boolean;
  email: boolean;
  sms: boolean;
  upcomingPayments: boolean;
}

export interface AdminDashboard {
  totalUsers: number;
  activeUsers: number;
  totalWalletBalance: string;
  reservedBalance: string;
  totalTransactions: number;
  successfulTransactions: number;
  failedTransactions: number;
  pendingTransactions: number;
  activeSchedules: number;
  bulkBatches: number;
  providerEvents: number;
}

export interface ReconciliationRun {
  id: string;
  status: string;
  summary?: {
    totalIssues?: number;
    paymentsChecked?: number;
    providerTransactionsChecked?: number;
    /** @deprecated Issue count; use totalIssues. */
    total?: number;
    ledgerBalanced?: boolean;
    [key: string]: unknown;
  } | null;
  startedAt: string;
  finishedAt?: string | null;
  records?: ReconciliationRecord[];
}

export interface ReconciliationRecord {
  id: string;
  runId: string;
  issue: string;
  severity: string;
  status: string;
  entityType?: string | null;
  entityId?: string | null;
  details?: Record<string, unknown> | null;
  createdAt: string;
}

export interface SimulationState {
  simulatedNow: string | null;
  realNow: string;
  offsetMs: string | number;
  providerDown: boolean;
  forceInsufficientFunds: boolean;
  pauseWorker: boolean;
  allowSelfApproval: boolean;
}

export interface PayeeDashboard {
  expectedTotal: string;
  received: string;
  outstanding: string;
  activePlans: number;
  upcoming: Array<{ planId: string; title: string; amount: string; dueDate: string }>;
  overdue: Array<{ planId: string; title: string; amount: string; dueDate: string }>;
  recentIncoming: Payment[];
  plans: InstallmentPlan[];
}
