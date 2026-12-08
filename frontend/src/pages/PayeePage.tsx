import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  Clock3,
  ListChecks,
  Wallet,
} from 'lucide-react';
import { api } from '@/lib/api';
import type { PayeeDashboard, Wallet as WalletType } from '@/lib/types';
import { formatDate, formatDateTime, formatMoney, formatRelative, titleCase } from '@/lib/format';
import {
  Alert,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  EmptyState,
  ErrorState,
  PageHeader,
  Skeleton,
  StatusBadge,
} from '@/components/ui';

export function PayeePage() {
  const dashboardQuery = useQuery({
    queryKey: ['payee', 'dashboard'],
    queryFn: async () => (await api.get<PayeeDashboard>('/payee/dashboard')).data,
  });

  const walletQuery = useQuery({
    queryKey: ['wallet'],
    queryFn: async () => (await api.get<WalletType>('/wallet')).data,
  });

  if (dashboardQuery.isLoading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-10 w-64" />
        <div className="grid gap-4 sm:grid-cols-4">{Array.from({ length: 4 }).map((_, index) => <Skeleton key={index} className="h-24" />)}</div>
        <Skeleton className="h-72" />
      </div>
    );
  }

  if (dashboardQuery.isError || !dashboardQuery.data) {
    return <ErrorState message="The payee dashboard could not be loaded." onRetry={() => dashboardQuery.refetch()} />;
  }

  const data = dashboardQuery.data;
  const totalExpected = BigInt(data.expectedTotal || '0');
  const received = BigInt(data.received || '0');
  const progress = totalExpected > 0n ? Number((received * 100n) / totalExpected) : 0;

  return (
    <div>
      <PageHeader
        title="Payee desk"
        description="Incoming installment obligations, expected payment dates and settlement history for your receiving wallet."
        actions={
          <Link to="/installments">
            <Button variant="outline">
              <ListChecks className="h-4 w-4" /> All plans
            </Button>
          </Link>
        }
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Card className="p-5">
          <p className="text-sm font-medium text-slate-500">Expected under active plans</p>
          <p className="mt-1.5 text-2xl font-bold text-slate-900">{formatMoney(data.expectedTotal)}</p>
          <p className="mt-1 text-xs text-slate-400">{data.activePlans} active plan(s)</p>
        </Card>
        <Card className="p-5">
          <p className="text-sm font-medium text-slate-500">Received</p>
          <p className="mt-1.5 text-2xl font-bold text-emerald-600">{formatMoney(data.received)}</p>
          <p className="mt-1 text-xs text-slate-400">Successful settlements only</p>
        </Card>
        <Card className="p-5">
          <p className="text-sm font-medium text-slate-500">Outstanding</p>
          <p className="mt-1.5 text-2xl font-bold text-slate-900">{formatMoney(data.outstanding)}</p>
          <p className="mt-1 text-xs text-slate-400">Future + overdue installments</p>
        </Card>
        <Card className="p-5">
          <p className="text-sm font-medium text-slate-500">Wallet balance</p>
          <p className="mt-1.5 text-2xl font-bold text-slate-900">{formatMoney(walletQuery.data?.availableBalance)}</p>
          <p className="mt-1 text-xs text-slate-400">Available to withdraw or send</p>
        </Card>
      </div>

      <Card className="mt-5">
        <CardContent className="py-5">
          <div className="flex items-center justify-between text-sm">
            <p className="font-semibold text-slate-800">Collection progress</p>
            <p className="text-slate-500">{Math.min(100, progress)}% received</p>
          </div>
          <div className="mt-3 h-2.5 overflow-hidden rounded-full bg-slate-100">
            <div className="h-full rounded-full bg-gradient-to-r from-emerald-400 to-brand-500" style={{ width: `${Math.min(100, progress)}%` }} />
          </div>
        </CardContent>
      </Card>

      <div className="mt-5 grid gap-5 xl:grid-cols-2">
        <Card>
          <CardHeader>
            <div>
              <CardTitle>Expected payments</CardTitle>
              <p className="mt-0.5 text-sm text-slate-500">Next installment dates generated from payer schedules.</p>
            </div>
            <CalendarClock className="h-4 w-4 text-slate-400" />
          </CardHeader>
          <CardContent className="pt-0">
            {data.upcoming.length === 0 ? (
              <EmptyState title="Nothing upcoming" description="When a payer creates an installment plan for you, dates appear here." icon={CalendarClock} />
            ) : (
              <div className="space-y-1">
                {data.upcoming.slice(0, 6).map((item, index) => (
                  <Link key={`${item.planId}-${index}`} to={`/installments/${item.planId}`} className="flex items-center gap-3 rounded-xl px-2 py-2.5 hover:bg-slate-50">
                    <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand-50 text-brand-600">
                      <Clock3 className="h-4 w-4" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold text-slate-800">{item.title}</p>
                      <p className="text-xs text-slate-500">{formatDateTime(item.dueDate)} · {formatRelative(item.dueDate)}</p>
                    </div>
                    <p className="text-sm font-semibold text-slate-900">{formatMoney(item.amount)}</p>
                  </Link>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <div>
              <CardTitle>Recent incoming</CardTitle>
              <p className="mt-0.5 text-sm text-slate-500">Successful payments into your wallet.</p>
            </div>
            <ArrowDownLeft className="h-4 w-4 text-slate-400" />
          </CardHeader>
          <CardContent className="pt-0">
            {data.recentIncoming.length === 0 ? (
              <EmptyState title="No incoming payments yet" description="Successful transfers and scheduled payments will appear here." icon={ArrowDownLeft} />
            ) : (
              <div className="space-y-1">
                {data.recentIncoming.map((payment) => (
                  <Link key={payment.id} to={`/transactions/${payment.id}`} className="flex items-center gap-3 rounded-xl px-2 py-2.5 hover:bg-slate-50">
                    <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600">
                      <ArrowDownLeft className="h-4 w-4" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold text-slate-800">{payment.description ?? titleCase(payment.type)}</p>
                      <p className="text-xs text-slate-500">{formatDateTime(payment.createdAt)}</p>
                    </div>
                    <div className="text-right">
                      <p className="text-sm font-semibold text-emerald-600">+{formatMoney(payment.amount)}</p>
                      <StatusBadge status={payment.status} />
                    </div>
                  </Link>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {data.overdue.length > 0 ? (
        <Alert tone="warning" title={`${data.overdue.length} overdue installment(s)`} className="mt-5">
          <div className="mt-2 space-y-1">
            {data.overdue.slice(0, 4).map((item, index) => (
              <div key={`${item.planId}-${index}`} className="flex items-center justify-between gap-3 text-xs">
                <span>{item.title} · due {formatDate(item.dueDate)}</span>
                <span className="font-semibold">{formatMoney(item.amount)}</span>
              </div>
            ))}
          </div>
        </Alert>
      ) : null}

      <Card className="mt-5">
        <CardHeader>
          <div>
            <CardTitle>Installment plans receivable</CardTitle>
            <p className="mt-0.5 text-sm text-slate-500">Plans where you are the designated payee.</p>
          </div>
        </CardHeader>
        <CardContent className="pt-0">
          {data.plans.length === 0 ? (
            <EmptyState title="No receivable plans" description="Ask the payer to create an installment plan with your wallet as beneficiary." icon={ListChecks} />
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Plan</th>
                    <th>Frequency</th>
                    <th>Progress</th>
                    <th>Received</th>
                    <th>Status</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {data.plans.map((plan) => (
                    <tr key={plan.id}>
                      <td>
                        <p className="font-semibold text-slate-800">{plan.title}</p>
                        <p className="text-xs text-slate-400">{formatMoney(plan.totalAmount)} total</p>
                      </td>
                      <td className="text-xs text-slate-500">{titleCase(plan.frequency)}</td>
                      <td>
                        <div className="flex items-center gap-2">
                          <div className="h-1.5 w-20 overflow-hidden rounded-full bg-slate-100">
                            <div className="h-full rounded-full bg-brand-500" style={{ width: `${plan.count ? (plan.paidCount / plan.count) * 100 : 0}%` }} />
                          </div>
                          <span className="text-xs text-slate-500">{plan.paidCount}/{plan.count}</span>
                        </div>
                      </td>
                      <td className="font-semibold text-emerald-600">{formatMoney(plan.received)}</td>
                      <td><StatusBadge status={plan.status} /></td>
                      <td className="text-right">
                        <Link to={`/installments/${plan.id}`}>
                          <Button variant="ghost" size="sm">
                            Open <ArrowRight className="h-3.5 w-3.5" />
                          </Button>
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <div className="mt-5 grid gap-3 rounded-2xl border border-slate-200 bg-white p-4 text-xs text-slate-500 sm:grid-cols-3">
        <p className="flex items-start gap-2"><CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-500" /> Successful transfers credit your liability account immediately.</p>
        <p className="flex items-start gap-2"><Wallet className="mt-0.5 h-3.5 w-3.5 shrink-0 text-brand-500" /> Wallet balances are verified against ledger entries.</p>
        <p className="flex items-start gap-2"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" /> Overdue installments remain outstanding until paid or cancelled by the payer.</p>
      </div>
    </div>
  );
}
