import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  CircleDollarSign,
  FileClock,
  Play,
  RefreshCw,
  Scale,
  Search,
  ShieldCheck,
  Users,
  XCircle,
} from 'lucide-react';
import { api, errorMessage } from '@/lib/api';
import type { AdminDashboard, Payment } from '@/lib/types';
import { formatDateTime, formatMoney, titleCase } from '@/lib/format';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  EmptyState,
  ErrorState,
  Input,
  PageHeader,
  PaginationControls,
  Skeleton,
  StatusBadge,
  TableSkeleton,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@/components/ui';
import { useToast } from '@/components/toast';

interface AdminUser {
  id: string;
  email: string;
  fullName: string;
  role: string;
  status: string;
  createdAt: string;
  wallet?: { availableBalance: string; reservedBalance: string } | null;
  _count?: { paymentsSent: number };
}

interface ReconciliationRecord {
  id: string;
  issue: string;
  severity: string;
  status: string;
  entityType?: string | null;
  entityId?: string | null;
  details?: Record<string, unknown> | null;
  createdAt: string;
}

interface ReconciliationRun {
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

interface LedgerCheck {
  balanced: boolean;
  discrepancies: unknown[];
  accounts?: number;
}

interface AuditLog {
  id: string;
  actorId: string;
  action: string;
  entityType: string;
  entityId?: string | null;
  metadata?: Record<string, unknown> | null;
  createdAt: string;
}

function StatCard({ label, value, hint, icon: Icon, tone = 'brand' }: {
  label: string;
  value: React.ReactNode;
  hint?: string;
  icon: React.ComponentType<{ className?: string }>;
  tone?: 'brand' | 'emerald' | 'amber' | 'rose' | 'violet';
}) {
  const tones = {
    brand: 'bg-brand-50 text-brand-600',
    emerald: 'bg-emerald-50 text-emerald-600',
    amber: 'bg-amber-50 text-amber-600',
    rose: 'bg-rose-50 text-rose-600',
    violet: 'bg-violet-50 text-violet-600',
  };
  return (
    <Card className="p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-sm font-medium text-slate-500">{label}</p>
          <p className="mt-1.5 text-2xl font-bold text-slate-900">{value}</p>
          {hint ? <p className="mt-1 text-xs text-slate-400">{hint}</p> : null}
        </div>
        <div className={`flex h-9 w-9 items-center justify-center rounded-xl ${tones[tone]}`}>
          <Icon className="h-4.5 w-4.5 h-[18px] w-[18px]" />
        </div>
      </div>
    </Card>
  );
}

export function AdminPage() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const [userSearch, setUserSearch] = React.useState('');
  const [userPage, setUserPage] = React.useState(1);
  const [auditPage, setAuditPage] = React.useState(1);

  React.useEffect(() => setUserPage(1), [userSearch]);

  const dashboardQuery = useQuery({
    queryKey: ['admin', 'dashboard'],
    queryFn: async () => (await api.get<AdminDashboard>('/admin/dashboard')).data,
  });

  const usersQuery = useQuery({
    queryKey: ['admin', 'users', { userSearch, userPage }],
    queryFn: async () => {
      const response = await api.get<AdminUser[]>(`/admin/users?page=${userPage}&pageSize=12&search=${encodeURIComponent(userSearch)}`);
      return { items: response.data, meta: response.meta };
    },
  });

  const reconciliationQuery = useQuery({
    queryKey: ['admin', 'reconciliation'],
    queryFn: async () => (await api.get<ReconciliationRun | null>('/admin/reconciliation')).data,
  });

  const ledgerQuery = useQuery({
    queryKey: ['admin', 'ledger-check'],
    queryFn: async () => (await api.get<LedgerCheck>('/admin/ledger-check')).data,
  });

  const auditQuery = useQuery({
    queryKey: ['admin', 'audit', auditPage],
    queryFn: async () => {
      const response = await api.get<AuditLog[]>(`/admin/audit-logs?page=${auditPage}&pageSize=12`);
      return { items: response.data, meta: response.meta };
    },
  });

  const failedQuery = useQuery({
    queryKey: ['admin', 'failed'],
    queryFn: async () => (await api.get<Payment[]>('/admin/failed-payments')).data,
  });

  const invalidateAll = React.useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ['admin'] });
    void queryClient.invalidateQueries({ queryKey: ['wallet'] });
    void queryClient.invalidateQueries({ queryKey: ['transactions'] });
  }, [queryClient]);

  const reconcile = useMutation({
    mutationFn: async () => (await api.post<ReconciliationRun>('/admin/reconciliation/run')).data,
    onSuccess: (run) => {
      const total = Number(run.summary?.totalIssues ?? run.summary?.total ?? run.records?.length ?? 0);
      if (total > 0) toast.warning('Reconciliation complete', `${total} issue(s) recorded.`);
      else toast.success('Reconciliation clean', 'No discrepancies found.');
      invalidateAll();
    },
    onError: (error) => toast.error('Reconciliation failed', errorMessage(error)),
  });

  const toggleSuspend = useMutation({
    mutationFn: async ({ id, suspended }: { id: string; suspended: boolean }) =>
      (await api.post(`/admin/users/${id}/suspend`, { suspended, reason: 'Admin console action' })).data,
    onSuccess: (_data, variables) => {
      toast.success(variables.suspended ? 'Account suspended' : 'Account reactivated');
      invalidateAll();
    },
    onError: (error) => toast.error('Could not update account', errorMessage(error)),
  });

  const resolveIssue = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: 'RESOLVED' | 'FALSE_POSITIVE' }) =>
      (await api.post(`/admin/reconciliation/${id}/resolve`, { status, note: 'Resolved from admin console' })).data,
    onSuccess: () => {
      toast.success('Issue updated');
      invalidateAll();
    },
    onError: (error) => toast.error('Could not resolve issue', errorMessage(error)),
  });

  const dashboard = dashboardQuery.data;
  const ledger = ledgerQuery.data;
  const run = reconciliationQuery.data;

  return (
    <div>
      <PageHeader
        title="Admin console"
        description="Platform-wide health, account controls, reconciliation and audit visibility. All actions are recorded."
        actions={
          <Button variant="outline" onClick={() => reconcile.mutate()} loading={reconcile.isPending}>
            <Play className="h-4 w-4" /> Run reconciliation
          </Button>
        }
      />

      {reconcile.isError ? (
        <Alert tone="danger" title="Reconciliation could not run" className="mb-4">
          {errorMessage(reconcile.error)}
        </Alert>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {dashboardQuery.isLoading || !dashboard ? (
          Array.from({ length: 4 }).map((_, index) => <Skeleton key={index} className="h-28" />)
        ) : (
          <>
            <StatCard label="Users" value={dashboard.totalUsers} hint={`${dashboard.activeUsers} active`} icon={Users} tone="brand" />
            <StatCard label="Payments" value={dashboard.totalTransactions} hint={`${dashboard.pendingTransactions} pending`} icon={Activity} tone="violet" />
            <StatCard label="Wallet balances" value={formatMoney(dashboard.totalWalletBalance)} hint={`${formatMoney(dashboard.reservedBalance)} reserved`} icon={CircleDollarSign} tone="emerald" />
            <StatCard label="Schedules" value={dashboard.activeSchedules} hint={`${dashboard.bulkBatches} bulk ${dashboard.bulkBatches === 1 ? 'batch' : 'batches'}`} icon={ShieldCheck} tone="brand" />
          </>
        )}
      </div>

      <div className="mt-4 grid gap-4 md:grid-cols-3">
        <Card className="p-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-xs font-medium text-slate-500">Successful payments</p>
              <p className="mt-1 text-xl font-bold text-emerald-600">{dashboard?.successfulTransactions ?? '—'}</p>
            </div>
            <CheckCircle2 className="h-5 w-5 text-emerald-500" />
          </div>
        </Card>
        <Card className="p-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-xs font-medium text-slate-500">Failed payments</p>
              <p className="mt-1 text-xl font-bold text-rose-600">{dashboard?.failedTransactions ?? '—'}</p>
            </div>
            <XCircle className="h-5 w-5 text-rose-500" />
          </div>
        </Card>
        <Card className="p-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-xs font-medium text-slate-500">Provider events</p>
              <p className="mt-1 text-xl font-bold text-slate-900">{dashboard?.providerEvents ?? '—'}</p>
            </div>
            <FileClock className="h-5 w-5 text-slate-400" />
          </div>
        </Card>
      </div>

      <Alert
        tone={ledger?.balanced ? 'success' : 'danger'}
        title={ledger?.balanced ? 'Ledger is balanced' : 'Ledger discrepancy detected'}
        className="mt-4"
      >
        {ledger?.balanced
          ? 'All posted ledger transactions have equal debits and credits.'
          : `${ledger?.discrepancies?.length ?? 0} unbalanced transaction(s) found. Run reconciliation for details.`}
      </Alert>

      <Tabs defaultValue="users" className="mt-6">
        <TabsList>
          <TabsTrigger value="users">Accounts</TabsTrigger>
          <TabsTrigger value="reconciliation">Reconciliation</TabsTrigger>
          <TabsTrigger value="failures">Failures</TabsTrigger>
          <TabsTrigger value="audit">Audit log</TabsTrigger>
        </TabsList>

        <TabsContent value="users">
          <Card>
            <CardHeader>
              <div>
                <CardTitle>User accounts</CardTitle>
                <p className="mt-0.5 text-sm text-slate-500">Suspension blocks login and financial actions for that account.</p>
              </div>
              <div className="relative w-full max-w-xs">
                <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <Input className="pl-9" placeholder="Search users" value={userSearch} onChange={(event) => setUserSearch(event.target.value)} />
              </div>
            </CardHeader>
            <CardContent className="pt-0">
              {usersQuery.isLoading ? (
                <TableSkeleton rows={6} cols={5} />
              ) : usersQuery.isError ? (
                <ErrorState message="Users could not be loaded." onRetry={() => usersQuery.refetch()} />
              ) : (usersQuery.data?.items.length ?? 0) === 0 ? (
                <EmptyState title="No users found" description="Try a different search term." icon={Users} />
              ) : (
                <>
                  <div className="table-wrap">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Account</th>
                          <th>Role</th>
                          <th>Status</th>
                          <th className="text-right">Balance</th>
                          <th className="text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {usersQuery.data?.items.map((user) => (
                          <tr key={user.id}>
                            <td>
                              <p className="font-semibold text-slate-800">{user.fullName}</p>
                              <p className="text-xs text-slate-400">{user.email}</p>
                            </td>
                            <td className="text-xs text-slate-500">{titleCase(user.role)}</td>
                            <td><StatusBadge status={user.status} /></td>
                            <td className="text-right font-semibold">{formatMoney(user.wallet?.availableBalance)}</td>
                            <td className="text-right">
                              <Button
                                variant={user.status === 'SUSPENDED' ? 'success' : 'outline'}
                                size="sm"
                                disabled={user.role === 'ADMIN'}
                                loading={toggleSuspend.isPending && toggleSuspend.variables?.id === user.id}
                                onClick={() => toggleSuspend.mutate({ id: user.id, suspended: user.status !== 'SUSPENDED' })}
                              >
                                {user.status === 'SUSPENDED' ? 'Reactivate' : 'Suspend'}
                              </Button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <PaginationControls
                    page={usersQuery.data?.meta?.page ?? 1}
                    totalPages={usersQuery.data?.meta?.totalPages ?? 1}
                    total={usersQuery.data?.meta?.total ?? 0}
                    onPageChange={setUserPage}
                    label="accounts"
                  />
                </>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="reconciliation">
          <Card>
            <CardHeader>
              <div>
                <CardTitle>Latest reconciliation</CardTitle>
                <p className="mt-0.5 text-sm text-slate-500">Compares payments, provider confirmations and ledger postings.</p>
              </div>
              <Button variant="outline" size="sm" onClick={() => void reconciliationQuery.refetch()}>
                <RefreshCw className="h-3.5 w-3.5" /> Refresh
              </Button>
            </CardHeader>
            <CardContent className="pt-0">
              {reconciliationQuery.isLoading ? (
                <Skeleton className="h-40" />
              ) : !run ? (
                <EmptyState title="No reconciliation yet" description="Run a reconciliation to compare internal records with provider events." icon={Scale} />
              ) : (
                <>
                  <div className="mb-4 grid gap-3 sm:grid-cols-4">
                    <div className="rounded-xl bg-slate-50 p-3">
                      <p className="text-xs text-slate-500">Run</p>
                      <p className="mt-0.5 font-mono text-xs text-slate-700">{run.id.slice(0, 12)}…</p>
                    </div>
                    <div className="rounded-xl bg-slate-50 p-3">
                      <p className="text-xs text-slate-500">Issues</p>
                      <p className="mt-0.5 text-lg font-bold text-slate-900">{Number(run.summary?.totalIssues ?? run.summary?.total ?? run.records?.length ?? 0)}</p>
                    </div>
                    <div className="rounded-xl bg-slate-50 p-3">
                      <p className="text-xs text-slate-500">Payments checked</p>
                      <p className="mt-0.5 text-lg font-bold text-slate-900">{run.summary?.paymentsChecked ?? '—'}</p>
                    </div>
                    <div className="rounded-xl bg-slate-50 p-3">
                      <p className="text-xs text-slate-500">Ledger</p>
                      <p className={`mt-0.5 text-sm font-semibold ${run.summary?.ledgerBalanced ? 'text-emerald-600' : 'text-rose-600'}`}>
                        {run.summary?.ledgerBalanced ? 'Balanced' : 'Check failed'}
                      </p>
                    </div>
                  </div>
                  <p className="mb-3 text-xs text-slate-400">Started {formatDateTime(run.startedAt)} · {titleCase(run.status)}</p>
                  {(run.records?.length ?? 0) === 0 ? (
                    <div className="flex items-center gap-2 rounded-xl bg-emerald-50 p-4 text-sm text-emerald-700">
                      <CheckCircle2 className="h-4 w-4" /> No discrepancies in this run.
                    </div>
                  ) : (
                    <div className="table-wrap">
                      <table className="data-table">
                        <thead>
                          <tr>
                            <th>Issue</th>
                            <th>Severity</th>
                            <th>Entity</th>
                            <th>Details</th>
                            <th>Status</th>
                            <th className="text-right">Action</th>
                          </tr>
                        </thead>
                        <tbody>
                          {run.records?.map((record) => (
                            <tr key={record.id}>
                              <td className="font-medium text-slate-700">{titleCase(record.issue)}</td>
                              <td><Badge tone={record.severity === 'CRITICAL' ? 'danger' : 'warning'}>{record.severity}</Badge></td>
                              <td className="font-mono text-xs text-slate-500">
                                {record.entityType ?? '—'} {record.entityId?.slice(0, 8) ?? ''}
                              </td>
                              <td className="max-w-xs truncate text-xs text-slate-500">
                                {JSON.stringify(record.details ?? {})}
                              </td>
                              <td><StatusBadge status={record.status} /></td>
                              <td className="text-right">
                                {record.status === 'OPEN' ? (
                                  <div className="flex justify-end gap-1">
                                    <Button
                                      variant="outline"
                                      size="sm"
                                      loading={resolveIssue.isPending && resolveIssue.variables?.id === record.id}
                                      onClick={() => resolveIssue.mutate({ id: record.id, status: 'RESOLVED' })}
                                    >
                                      Resolve
                                    </Button>
                                    <Button
                                      variant="ghost"
                                      size="sm"
                                      onClick={() => resolveIssue.mutate({ id: record.id, status: 'FALSE_POSITIVE' })}
                                    >
                                      False positive
                                    </Button>
                                  </div>
                                ) : (
                                  <span className="text-xs text-slate-400">Done</span>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="failures">
          <Card>
            <CardHeader>
              <div>
                <CardTitle>Failed payments</CardTitle>
                <p className="mt-0.5 text-sm text-slate-500">Latest failed and permanently failed transactions across the platform.</p>
              </div>
            </CardHeader>
            <CardContent className="pt-0">
              {failedQuery.isLoading ? (
                <TableSkeleton rows={5} cols={5} />
              ) : (failedQuery.data?.length ?? 0) === 0 ? (
                <EmptyState title="No failed payments" description="Failed payments will be listed here for investigation." icon={CheckCircle2} />
              ) : (
                <div className="table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Reference</th>
                        <th>Type</th>
                        <th>Status</th>
                        <th>Reason</th>
                        <th className="text-right">Amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {failedQuery.data?.slice(0, 50).map((payment) => (
                        <tr key={payment.id}>
                          <td className="font-mono text-xs text-slate-600">{payment.reference}</td>
                          <td className="text-xs text-slate-500">{titleCase(payment.type)}</td>
                          <td><StatusBadge status={payment.status} /></td>
                          <td className="max-w-xs truncate text-xs text-rose-600">{payment.failureReason ?? '—'}</td>
                          <td className="text-right font-semibold">{formatMoney(payment.total)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="audit">
          <Card>
            <CardHeader>
              <div>
                <CardTitle>Audit log</CardTitle>
                <p className="mt-0.5 text-sm text-slate-500">Administrative and security-relevant actions with actor and timestamp.</p>
              </div>
            </CardHeader>
            <CardContent className="pt-0">
              {auditQuery.isLoading ? (
                <TableSkeleton rows={6} cols={4} />
              ) : (auditQuery.data?.items.length ?? 0) === 0 ? (
                <EmptyState title="No audit events" description="Actions will appear here as they happen." icon={FileClock} />
              ) : (
                <>
                  <div className="table-wrap">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Action</th>
                          <th>Entity</th>
                          <th>Actor</th>
                          <th>Time</th>
                        </tr>
                      </thead>
                      <tbody>
                        {auditQuery.data?.items.map((log) => (
                          <tr key={log.id}>
                            <td className="font-medium text-slate-700">{titleCase(log.action)}</td>
                            <td className="text-xs text-slate-500">
                              {titleCase(log.entityType)} {log.entityId?.slice(0, 8) ?? ''}
                            </td>
                            <td className="font-mono text-xs text-slate-400">{log.actorId.slice(0, 8)}…</td>
                            <td className="whitespace-nowrap text-xs text-slate-500">{formatDateTime(log.createdAt)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <PaginationControls
                    page={auditQuery.data?.meta?.page ?? 1}
                    totalPages={auditQuery.data?.meta?.totalPages ?? 1}
                    total={auditQuery.data?.meta?.total ?? 0}
                    onPageChange={setAuditPage}
                    label="events"
                  />
                </>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {ledger && !ledger.balanced ? (
        <Alert tone="warning" title="Investigate before enabling payouts" className="mt-5">
          <span className="flex items-center gap-1.5"><AlertTriangle className="h-3.5 w-3.5" /> Ledger integrity check failed. Resolve discrepancies first.</span>
        </Alert>
      ) : null}
    </div>
  );
}
