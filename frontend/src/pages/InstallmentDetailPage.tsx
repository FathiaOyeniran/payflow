import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, CalendarClock, CheckCircle2, ExternalLink } from 'lucide-react';
import { api } from '@/lib/api';
import type { InstallmentPlan } from '@/lib/types';
import { formatDate, formatDateTime, formatMoney, formatRelative, titleCase } from '@/lib/format';
import {
  Alert,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ErrorState,
  PageHeader,
  Skeleton,
  StatusBadge,
} from '@/components/ui';

export function InstallmentDetailPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();

  const query = useQuery({
    queryKey: ['installment', id],
    queryFn: async () => (await api.get<InstallmentPlan>(`/installments/${id}`)).data,
    enabled: Boolean(id),
  });

  if (query.isLoading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-28" />
        <Skeleton className="h-72" />
      </div>
    );
  }

  if (query.isError || !query.data) return <ErrorState message="This installment plan could not be found." onRetry={() => query.refetch()} />;

  const plan = query.data;
  const installments = plan.installments ?? [];
  const progress = plan.progress ?? (plan.count ? Math.round((plan.paidCount / plan.count) * 100) : 0);
  const paid = installments.filter((item) => item.status === 'PAID').length;

  return (
    <div>
      <button className="mb-3 inline-flex items-center gap-1.5 text-sm font-medium text-slate-500 hover:text-slate-800" onClick={() => navigate('/installments')}>
        <ArrowLeft className="h-4 w-4" /> Back to plans
      </button>

      <PageHeader
        title={plan.title}
        description={`${titleCase(plan.frequency)} plan for ${plan.beneficiary?.name ?? 'beneficiary'} · ${plan.count} installments.`}
        actions={<StatusBadge status={plan.status} className="text-sm" />}
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Card className="p-4">
          <p className="text-xs font-medium text-slate-500">Total plan value</p>
          <p className="mt-1 text-xl font-bold text-slate-900">{formatMoney(plan.totalAmount)}</p>
        </Card>
        <Card className="p-4">
          <p className="text-xs font-medium text-slate-500">Received</p>
          <p className="mt-1 text-xl font-bold text-emerald-600">{formatMoney(plan.received ?? '0')}</p>
        </Card>
        <Card className="p-4">
          <p className="text-xs font-medium text-slate-500">Outstanding</p>
          <p className="mt-1 text-xl font-bold text-slate-900">{formatMoney(plan.outstanding ?? plan.totalAmount)}</p>
        </Card>
        <Card className="p-4">
          <p className="text-xs font-medium text-slate-500">Next expected</p>
          <p className="mt-1 text-lg font-bold text-slate-900">{plan.nextExpectedDate ? formatDate(plan.nextExpectedDate) : '—'}</p>
          <p className="text-xs text-slate-400">{plan.nextExpectedDate ? formatRelative(plan.nextExpectedDate) : 'All caught up'}</p>
        </Card>
      </div>

      <Card className="mt-5">
        <CardContent className="py-5">
          <div className="flex items-center justify-between text-sm">
            <p className="font-semibold text-slate-800">Payment progress</p>
            <p className="text-slate-500">
              {paid} of {plan.count} paid · {Math.round(progress)}%
            </p>
          </div>
          <div className="mt-3 h-2.5 overflow-hidden rounded-full bg-slate-100">
            <div className="h-full rounded-full bg-gradient-to-r from-brand-500 to-emerald-400" style={{ width: `${Math.min(100, progress)}%` }} />
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-1 text-xs text-slate-500">
            <span>Installment amount: <span className="font-semibold text-slate-700">{formatMoney(plan.installmentAmount)}</span></span>
            <span>Start: <span className="font-semibold text-slate-700">{formatDate(plan.startDate)}</span></span>
            <span>End: <span className="font-semibold text-slate-700">{plan.endDate ? formatDate(plan.endDate) : '—'}</span></span>
          </div>
        </CardContent>
      </Card>

      {plan.outstanding && Number(plan.outstanding) > 0 ? (
        <Alert tone="info" title="Payments execute from your wallet" className="mt-5">
          Each installment has its own schedule and reservation. Top up before the due date to avoid a failed occurrence and retry.
        </Alert>
      ) : null}

      <Card className="mt-5">
        <CardHeader>
          <div>
            <CardTitle>Installment schedule</CardTitle>
            <p className="mt-0.5 text-sm text-slate-500">Linked one-time schedules keep execution and the plan in sync.</p>
          </div>
        </CardHeader>
        <CardContent className="pt-0">
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Due date</th>
                  <th>Amount</th>
                  <th>Status</th>
                  <th>Paid at</th>
                  <th className="text-right">Schedule</th>
                </tr>
              </thead>
              <tbody>
                {installments.map((installment) => (
                  <tr key={installment.id}>
                    <td className="text-xs text-slate-400">{installment.index}</td>
                    <td>
                      <p className="text-sm text-slate-700">{formatDateTime(installment.dueDate)}</p>
                      <p className="text-xs text-slate-400">{formatRelative(installment.dueDate)}</p>
                    </td>
                    <td className="font-semibold text-slate-900">{formatMoney(installment.amount)}</td>
                    <td>
                      <StatusBadge status={installment.status} />
                      {installment.status === 'PAID' ? <CheckCircle2 className="ml-1 inline h-3.5 w-3.5 text-emerald-500" /> : null}
                    </td>
                    <td className="text-xs text-slate-500">{installment.paidAt ? formatDateTime(installment.paidAt) : '—'}</td>
                    <td className="text-right">
                      {installment.scheduleId ? (
                        <Link to={`/schedules/${installment.scheduleId}`}>
                          <Button variant="ghost" size="sm">
                            Open <ExternalLink className="h-3.5 w-3.5" />
                          </Button>
                        </Link>
                      ) : (
                        <span className="text-xs text-slate-400">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      <div className="mt-4 flex items-center gap-2 text-xs text-slate-400">
        <CalendarClock className="h-3.5 w-3.5" />
        Date generation is deterministic and timezone-aware; month-end and leap-year rules are applied server-side.
      </div>
    </div>
  );
}
