import * as React from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  ArrowDownLeft,
  ArrowRight,
  ArrowUpRight,
  BellRing,
  CalendarClock,
  CalendarPlus,
  Clock3,
  Plus,
  Send,
  ShieldCheck,
  Wallet as WalletIcon,
} from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { api } from '@/lib/api';
import type { Notification, Payment, Schedule, Wallet } from '@/lib/types';
import { formatDate, formatDateTime, formatMoney, formatMoneyCompact, formatRelative, titleCase } from '@/lib/format';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  EmptyState,
  ErrorState,
  Skeleton,
  StatusBadge,
} from '@/components/ui';
import { FundWalletDialog, TransferDialog } from '@/components/payment-dialogs';

function StatCard({
  label,
  value,
  hint,
  icon: Icon,
  tone = 'brand',
}: {
  label: string;
  value: string;
  hint?: string;
  icon: React.ComponentType<{ className?: string }>;
  tone?: 'brand' | 'emerald' | 'amber' | 'violet';
}) {
  const tones = {
    brand: 'bg-brand-50 text-brand-600',
    emerald: 'bg-emerald-50 text-emerald-600',
    amber: 'bg-amber-50 text-amber-600',
    violet: 'bg-violet-50 text-violet-600',
  };
  return (
    <Card className="p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-sm font-medium text-slate-500">{label}</p>
          <p className="mt-1.5 text-2xl font-bold tracking-tight text-slate-900">{value}</p>
          {hint ? <p className="mt-1 text-xs text-slate-400">{hint}</p> : null}
        </div>
        <div className={`rounded-xl p-2.5 ${tones[tone]}`}>
          <Icon className="h-5 w-5" />
        </div>
      </div>
    </Card>
  );
}

function buildChart(transactions: Payment[]) {
  const months: Array<{ key: string; label: string; outflow: number; inflow: number }> = [];
  const now = new Date();
  for (let offset = 5; offset >= 0; offset -= 1) {
    const date = new Date(now.getFullYear(), now.getMonth() - offset, 1);
    months.push({
      key: `${date.getFullYear()}-${date.getMonth()}`,
      label: new Intl.DateTimeFormat('en', { month: 'short' }).format(date),
      outflow: 0,
      inflow: 0,
    });
  }
  transactions.forEach((payment) => {
    const date = new Date(payment.createdAt);
    const key = `${date.getFullYear()}-${date.getMonth()}`;
    const bucket = months.find((month) => month.key === key);
    if (!bucket) return;
    const amount = Number(payment.total) / 100;
    if (payment.type === 'FUNDING' || payment.direction === 'CREDIT') bucket.inflow += amount;
    else bucket.outflow += amount;
  });
  return months.map((month) => ({ ...month, outflow: Math.round(month.outflow), inflow: Math.round(month.inflow) }));
}

export function DashboardPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [transferOpen, setTransferOpen] = React.useState(false);
  const [fundOpen, setFundOpen] = React.useState(false);

  const walletQuery = useQuery({
    queryKey: ['wallet'],
    queryFn: async () => (await api.get<Wallet>('/wallet')).data,
  });

  const schedulesQuery = useQuery({
    queryKey: ['schedules', 'upcoming'],
    queryFn: async () => (await api.get<Schedule[]>('/schedules?pageSize=50')).data,
  });

  const transactionsQuery = useQuery({
    queryKey: ['transactions', 'dashboard'],
    queryFn: async () => (await api.get<Payment[]>('/transactions?pageSize=100')).data,
  });

  const notificationsQuery = useQuery({
    queryKey: ['notifications', 'latest'],
    queryFn: async () => (await api.get<{ items: Notification[]; unread: number }>('/notifications?pageSize=4')).data,
  });

  const wallet = walletQuery.data;
  const transactions = transactionsQuery.data ?? [];
  const upcoming = [...(schedulesQuery.data ?? [])]
    .filter((schedule) => schedule.nextRunAt && ['ACTIVE', 'PENDING', 'PAUSED'].includes(schedule.status))
    .sort((a, b) => new Date(a.nextRunAt!).getTime() - new Date(b.nextRunAt!).getTime())
    .slice(0, 5);
  const upcomingTotal = upcoming.reduce((sum, schedule) => sum + Number(schedule.amount), 0);
  const chartData = buildChart(transactions);
  const recent = transactions.slice(0, 6);

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm font-medium text-slate-500">{formatDate(new Date(), { weekday: 'long' })}</p>
          <h1 className="mt-0.5 text-2xl font-bold tracking-tight text-slate-900">
            Hello, {user?.fullName?.split(' ')[0] ?? 'there'} 👋
          </h1>
          <p className="mt-1 text-sm text-slate-500">Here is what is moving through your wallet and schedule queue.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => setFundOpen(true)}>
            <Plus className="h-4 w-4" /> Fund wallet
          </Button>
          <Button onClick={() => setTransferOpen(true)}>
            <Send className="h-4 w-4" /> Send money
          </Button>
        </div>
      </div>

      {user?.status === 'PENDING_VERIFICATION' ? (
        <Alert tone="warning" title="Email verification pending" className="mb-5">
          Your account works in this demo, but some receiving features may be limited. Visit Settings to verify or update your profile.
        </Alert>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {walletQuery.isLoading ? (
          Array.from({ length: 4 }).map((_, index) => <Skeleton key={index} className="h-[118px] rounded-2xl" />)
        ) : (
          <>
            <StatCard
              label="Available balance"
              value={formatMoney(wallet?.availableBalance)}
              hint={wallet?.ledgerVerified ? 'Ledger verified' : 'Ledger check pending'}
              icon={WalletIcon}
              tone="brand"
            />
            <StatCard
              label="Reserved for schedules"
              value={formatMoney(wallet?.reservedBalance)}
              hint={`${(schedulesQuery.data ?? []).filter((s) => s.status === 'ACTIVE').length} active schedules`}
              icon={ShieldCheck}
              tone="violet"
            />
            <StatCard
              label="Upcoming (next 5)"
              value={formatMoneyCompact(upcomingTotal)}
              hint={upcoming[0] ? `Next ${formatRelative(upcoming[0].nextRunAt)}` : 'Nothing queued'}
              icon={CalendarClock}
              tone="amber"
            />
            <StatCard
              label="Recent activity"
              value={String(transactions.length)}
              hint="Transactions in your last 100"
              icon={ArrowUpRight}
              tone="emerald"
            />
          </>
        )}
      </div>

      <div className="mt-5 grid gap-5 xl:grid-cols-[1.5fr_1fr]">
        <Card>
          <CardHeader>
            <div>
              <CardTitle>Cash flow</CardTitle>
              <CardDescription>Money in and out over the last six months (simulated).</CardDescription>
            </div>
            <div className="flex items-center gap-3 text-xs font-medium text-slate-500">
              <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-brand-500" /> Outflow</span>
              <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-emerald-400" /> Inflow</span>
            </div>
          </CardHeader>
          <CardContent>
            {transactionsQuery.isLoading ? (
              <Skeleton className="h-64" />
            ) : transactions.length === 0 ? (
              <EmptyState title="No activity yet" description="Fund your wallet or send your first transfer to see the chart." icon={WalletIcon} />
            ) : (
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={chartData} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
                    <defs>
                      <linearGradient id="outflow" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#3b66f5" stopOpacity={0.25} />
                        <stop offset="95%" stopColor="#3b66f5" stopOpacity={0} />
                      </linearGradient>
                      <linearGradient id="inflow" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#34d399" stopOpacity={0.25} />
                        <stop offset="95%" stopColor="#34d399" stopOpacity={0} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="4 4" stroke="#e2e8f0" vertical={false} />
                    <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fontSize: 12, fill: '#94a3b8' }} />
                    <YAxis tickLine={false} axisLine={false} tick={{ fontSize: 11, fill: '#94a3b8' }} tickFormatter={(value) => formatMoneyCompact(Number(value) * 100)} />
                    <Tooltip
                      formatter={(value: number, name: string) => [formatMoney(Number(value) * 100), titleCase(name)]}
                      contentStyle={{ borderRadius: 12, border: '1px solid #e2e8f0', fontSize: 12 }}
                    />
                    <Area type="monotone" dataKey="outflow" stroke="#3b66f5" strokeWidth={2} fill="url(#outflow)" />
                    <Area type="monotone" dataKey="inflow" stroke="#34d399" strokeWidth={2} fill="url(#inflow)" />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <div>
              <CardTitle>Upcoming payments</CardTitle>
              <CardDescription>Generated from deterministic schedule occurrences.</CardDescription>
            </div>
            <Link to="/schedules" className="text-xs font-semibold text-brand-600 hover:text-brand-700">
              View all
            </Link>
          </CardHeader>
          <CardContent className="pt-0">
            {schedulesQuery.isLoading ? (
              <div className="space-y-2">
                {Array.from({ length: 4 }).map((_, index) => (
                  <Skeleton key={index} className="h-14" />
                ))}
              </div>
            ) : upcoming.length === 0 ? (
              <EmptyState
                title="No upcoming payments"
                description="Create a schedule to automate rent, bills or payroll."
                icon={CalendarClock}
                action={
                  <Button size="sm" onClick={() => navigate('/schedules')}>
                    <CalendarPlus className="h-4 w-4" /> Create schedule
                  </Button>
                }
              />
            ) : (
              <div className="space-y-1">
                {upcoming.map((schedule) => (
                  <Link
                    key={schedule.id}
                    to={`/schedules/${schedule.id}`}
                    className="flex items-center gap-3 rounded-xl px-2 py-2.5 transition hover:bg-slate-50"
                  >
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-600">
                      <Clock3 className="h-4 w-4" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold text-slate-800">{schedule.title}</p>
                      <p className="text-xs text-slate-500">
                        {formatDateTime(schedule.nextRunAt)} · {titleCase(schedule.frequency)}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="text-sm font-semibold text-slate-900">{formatMoney(schedule.amount)}</p>
                      <StatusBadge status={schedule.status} />
                    </div>
                  </Link>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      <div className="mt-5 grid gap-5 xl:grid-cols-[1.5fr_1fr]">
        <Card>
          <CardHeader>
            <div>
              <CardTitle>Recent transactions</CardTitle>
              <CardDescription>Latest movements across your wallet.</CardDescription>
            </div>
            <Link to="/transactions" className="inline-flex items-center gap-1 text-xs font-semibold text-brand-600 hover:text-brand-700">
              All transactions <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </CardHeader>
          <CardContent className="pt-0">
            {transactionsQuery.isLoading ? (
              <div className="space-y-2">
                {Array.from({ length: 5 }).map((_, index) => (
                  <Skeleton key={index} className="h-12" />
                ))}
              </div>
            ) : transactionsQuery.isError ? (
              <ErrorState message="Transactions could not be loaded." onRetry={() => transactionsQuery.refetch()} />
            ) : recent.length === 0 ? (
              <EmptyState title="No transactions yet" description="Send money or fund your wallet to get started." icon={ArrowUpRight} />
            ) : (
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Description</th>
                      <th>Date</th>
                      <th>Status</th>
                      <th className="text-right">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recent.map((payment) => (
                      <tr key={payment.id}>
                        <td>
                          <Link to={`/transactions/${payment.id}`} className="font-medium text-slate-800 hover:text-brand-600">
                            {payment.description ?? titleCase(payment.type)}
                          </Link>
                          <p className="text-xs text-slate-400">{payment.reference}</p>
                        </td>
                        <td className="whitespace-nowrap text-xs text-slate-500">{formatDate(payment.createdAt)}</td>
                        <td><StatusBadge status={payment.status} /></td>
                        <td className="text-right">
                          <span className={payment.type === 'FUNDING' ? 'font-semibold text-emerald-600' : 'font-semibold text-slate-900'}>
                            {payment.type === 'FUNDING' ? '+' : '−'}
                            {formatMoney(payment.total)}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <div>
              <CardTitle>Notifications</CardTitle>
              <CardDescription>Execution alerts and reminders.</CardDescription>
            </div>
            <Link to="/notifications" className="text-xs font-semibold text-brand-600 hover:text-brand-700">
              View all
            </Link>
          </CardHeader>
          <CardContent className="space-y-2 pt-0">
            {notificationsQuery.isLoading ? (
              <Skeleton className="h-28" />
            ) : notificationsQuery.data?.items.length ? (
              notificationsQuery.data.items.map((item) => (
                <Link
                  key={item.id}
                  to="/notifications"
                  className="flex gap-3 rounded-xl border border-slate-100 p-3 transition hover:border-slate-200 hover:bg-slate-50"
                >
                  <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-500">
                    <BellRing className="h-4 w-4" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <p className="truncate text-sm font-semibold text-slate-800">{item.title}</p>
                      {!item.readAt ? <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-brand-500" /> : null}
                    </div>
                    <p className="mt-0.5 line-clamp-2 text-xs text-slate-500">{item.message}</p>
                    <p className="mt-1 text-[11px] text-slate-400">{formatRelative(item.createdAt)}</p>
                  </div>
                </Link>
              ))
            ) : (
              <EmptyState title="You're all caught up" description="Notifications from schedules and transfers will appear here." icon={BellRing} />
            )}
            <div className="mt-2 flex items-center gap-2 rounded-xl bg-slate-50 p-3 text-xs text-slate-500">
              <ArrowDownLeft className="h-4 w-4 shrink-0 text-slate-400" />
              Payments are processed in the background; retries use your simulated clock.
            </div>
          </CardContent>
        </Card>
      </div>

      <TransferDialog open={transferOpen} onOpenChange={setTransferOpen} />
      <FundWalletDialog open={fundOpen} onOpenChange={setFundOpen} />
    </div>
  );
}
