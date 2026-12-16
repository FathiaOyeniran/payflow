import * as React from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  CalendarClock,
  CheckCircle2,
  Clock3,
  Pause,
  Pencil,
  Play,
  ReceiptText,
  RotateCw,
  ShieldCheck,
  Trash2,
  UserRound,
} from 'lucide-react';
import { api, errorMessage } from '@/lib/api';
import type { Payment, Schedule } from '@/lib/types';
import { formatDate, formatDateTime, formatMoney, formatRelative, titleCase } from '@/lib/format';
import {
  Alert,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Dialog,
  ErrorState,
  PageHeader,
  Skeleton,
  StatusBadge,
} from '@/components/ui';
import { useToast } from '@/components/toast';
import { ScheduleDialog } from '@/components/ScheduleDialog';
import { useAuth } from '@/context/AuthContext';

function Metric({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-xl border border-slate-100 bg-slate-50/60 p-3.5">
      <p className="text-xs font-medium text-slate-500">{label}</p>
      <p className="mt-1 text-lg font-bold text-slate-900">{value}</p>
      {hint ? <p className="mt-0.5 text-[11px] text-slate-400">{hint}</p> : null}
    </div>
  );
}

export function ScheduleDetailPage() {
  const { user } = useAuth();
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [editOpen, setEditOpen] = React.useState(false);
  const [cancelOpen, setCancelOpen] = React.useState(false);

  const scheduleQuery = useQuery({
    queryKey: ['schedule', id],
    queryFn: async () => (await api.get<Schedule>(`/schedules/${id}`)).data,
    enabled: Boolean(id),
  });

  const historyQuery = useQuery({
    queryKey: ['schedule', id, 'history'],
    queryFn: async () => (await api.get<Payment[]>(`/schedules/${id}/history`)).data,
    enabled: Boolean(id),
  });

  const action = useMutation({
    mutationFn: async (kind: 'pause' | 'resume' | 'cancel') => {
      const { data } =
        kind === 'cancel'
          ? await api.delete<Schedule>(`/schedules/${id}`)
          : await api.post<Schedule>(`/schedules/${id}/${kind}`);
      return { data, kind };
    },
    onSuccess: ({ data, kind }) => {
      toast.success(
        kind === 'cancel' ? 'Schedule cancelled' : data.status === 'PAUSED' ? 'Schedule paused' : 'Schedule resumed',
        data.title,
      );
      setCancelOpen(false);
      void queryClient.invalidateQueries({ queryKey: ['schedule', id] });
      void queryClient.invalidateQueries({ queryKey: ['schedules'] });
      void queryClient.invalidateQueries({ queryKey: ['wallet'] });
    },
    onError: (error) => toast.error('Action failed', errorMessage(error)),
  });

  const runDue = useMutation({
    mutationFn: async () => (await api.post<{ processed: number }>('/schedules/run-due')).data,
    onSuccess: (data) => {
      toast.success('Scheduler tick complete', `${data.processed ?? 0} occurrence(s) processed.`);
      void queryClient.invalidateQueries({ queryKey: ['schedule', id] });
      void queryClient.invalidateQueries({ queryKey: ['schedules'] });
      void queryClient.invalidateQueries({ queryKey: ['transactions'] });
      void queryClient.invalidateQueries({ queryKey: ['wallet'] });
    },
    onError: (error) => toast.error('Scheduler tick failed', errorMessage(error)),
  });

  if (scheduleQuery.isLoading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-10 w-64" />
        <div className="grid gap-4 sm:grid-cols-4">
          {Array.from({ length: 4 }).map((_, index) => (
            <Skeleton key={index} className="h-24" />
          ))}
        </div>
        <Skeleton className="h-72" />
      </div>
    );
  }

  if (scheduleQuery.isError || !scheduleQuery.data) {
    return <ErrorState message="This schedule could not be found." onRetry={() => scheduleQuery.refetch()} />;
  }

  const schedule = scheduleQuery.data;
  const occurrences = schedule.occurrences ?? [];
  const history = historyQuery.data ?? [];
  let snapshot: Record<string, unknown> | null = null;
  try {
    snapshot = schedule.beneficiarySnapshot ? (JSON.parse(schedule.beneficiarySnapshot) as Record<string, unknown>) : null;
  } catch {
    snapshot = null;
  }
  const cancelled = schedule.status === 'CANCELLED';
  const paused = schedule.status === 'PAUSED';

  return (
    <div>
      <button className="mb-3 inline-flex items-center gap-1.5 text-sm font-medium text-slate-500 hover:text-slate-800" onClick={() => navigate('/schedules')}>
        <ArrowLeft className="h-4 w-4" /> Back to schedules
      </button>

      <PageHeader
        title={schedule.title}
        description={schedule.description ?? `${titleCase(schedule.frequency)} payment to ${schedule.beneficiary?.name ?? 'beneficiary'}.`}
        actions={
          <>
            {user?.role === 'ADMIN' ? (
              <Button variant="outline" onClick={() => runDue.mutate()} loading={runDue.isPending}>
                <RotateCw className="h-4 w-4" /> Run due
              </Button>
            ) : null}
            {!['COMPLETED', 'CANCELLED'].includes(schedule.status) ? (
              <Button variant="outline" onClick={() => setEditOpen(true)}>
                <Pencil className="h-4 w-4" /> Edit
              </Button>
            ) : null}
            {['ACTIVE', 'PENDING'].includes(schedule.status) ? (
              <Button variant="outline" onClick={() => action.mutate('pause')} loading={action.isPending}>
                <Pause className="h-4 w-4" /> Pause
              </Button>
            ) : paused ? (
              <Button variant="outline" onClick={() => action.mutate('resume')} loading={action.isPending}>
                <Play className="h-4 w-4" /> Resume
              </Button>
            ) : null}
            {!cancelled && schedule.status !== 'COMPLETED' ? (
              <Button variant="danger" onClick={() => setCancelOpen(true)}>
                <Trash2 className="h-4 w-4" /> Cancel
              </Button>
            ) : null}
          </>
        }
      />

      <div className="mb-5 flex flex-wrap items-center gap-2">
        <StatusBadge status={schedule.status} />
        <span className="text-xs text-slate-500">
          {titleCase(schedule.frequency)} · every {schedule.interval} · {schedule.timezone}
        </span>
        <span className="text-xs text-slate-400">Created {formatDate(schedule.createdAt)}</span>
      </div>

      {schedule.status === 'PENDING' ? (
        <Alert tone="warning" title="Waiting for wallet funds" className="mb-5">
          The first occurrence could not be reserved. Top up your available balance, then run the scheduler again.
        </Alert>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Metric label="Amount per occurrence" value={formatMoney(schedule.amount)} hint={`Fee ${formatMoney(schedule.fee)}`} />
        <Metric label="Total scheduled" value={formatMoney(schedule.totalScheduled ?? '0')} hint={`${occurrences.length} generated occurrences`} />
        <Metric
          label="Completed"
          value={`${schedule.completedPayments ?? occurrences.filter((occurrence) => occurrence.status === 'SUCCESS').length}`}
          hint={`${schedule.remainingPayments ?? 0} remaining`}
        />
        <Metric label="Next run" value={schedule.nextRunAt ? formatDateTime(schedule.nextRunAt) : '—'} hint={schedule.nextRunAt ? formatRelative(schedule.nextRunAt) : 'Not scheduled'} />
      </div>

      <div className="mt-5 grid gap-5 xl:grid-cols-[1.6fr_1fr]">
        <Card>
          <CardHeader>
            <div>
              <CardTitle>Occurrences</CardTitle>
              <p className="mt-0.5 text-sm text-slate-500">Deterministic records generated from this schedule's recurrence rule.</p>
            </div>
            <span className="inline-flex items-center gap-1.5 text-xs text-slate-400">
              <CalendarClock className="h-3.5 w-3.5" /> {occurrences.length} total
            </span>
          </CardHeader>
          <CardContent className="pt-0">
            {occurrences.length === 0 ? (
              <p className="rounded-xl bg-slate-50 p-4 text-sm text-slate-500">No occurrences have been generated yet.</p>
            ) : (
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>Scheduled for</th>
                      <th>Status</th>
                      <th>Attempts</th>
                      <th>Last error / retry</th>
                    </tr>
                  </thead>
                  <tbody>
                    {occurrences.map((occurrence) => (
                      <tr key={occurrence.id}>
                        <td className="text-xs text-slate-400">{occurrence.occurrenceIndex + 1}</td>
                        <td>
                          <p className="text-sm text-slate-700">{formatDateTime(occurrence.scheduledFor)}</p>
                          <p className="text-xs text-slate-400">{formatRelative(occurrence.scheduledFor)}</p>
                        </td>
                        <td><StatusBadge status={occurrence.status} /></td>
                        <td className="text-xs text-slate-500">{occurrence.attempts}</td>
                        <td>
                          {occurrence.lastError ? <p className="max-w-[220px] text-xs text-rose-600">{occurrence.lastError}</p> : <p className="text-xs text-slate-400">—</p>}
                          {occurrence.nextRetryAt ? <p className="mt-0.5 text-[11px] text-slate-400">Retry {formatRelative(occurrence.nextRetryAt)}</p> : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>

        <div className="space-y-5">
          <Card>
            <CardHeader>
              <CardTitle>Beneficiary snapshot</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 pt-0">
              <div className="flex items-center gap-3 rounded-xl bg-slate-50 p-3">
                <div className="flex h-9 w-9 items-center justify-center rounded-full bg-white text-slate-500 shadow-sm">
                  <UserRound className="h-4 w-4" />
                </div>
                <div>
                  <p className="text-sm font-semibold text-slate-800">{String(snapshot?.name ?? schedule.beneficiary?.name ?? '—')}</p>
                  <p className="text-xs text-slate-500">
                    {snapshot?.walletUserId ? 'Platform wallet' : `${String(snapshot?.bankName ?? schedule.beneficiary?.bankName ?? 'Bank')} · ${String(snapshot?.accountNumber ?? schedule.beneficiary?.accountNumber ?? '')}`}
                  </p>
                </div>
              </div>
              <div className="flex gap-2 rounded-xl border border-emerald-100 bg-emerald-50 p-3 text-xs text-emerald-800">
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
                Existing occurrences always use this snapshot, even if the beneficiary record is edited later.
              </div>
              <div className="space-y-2 text-sm">
                <div className="flex justify-between">
                  <span className="text-slate-500">Reserve funds</span>
                  <span className="font-medium">{schedule.reserveFunds ? 'Yes' : 'No'}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Notify before</span>
                  <span className="font-medium">{schedule.notifyBeforeHours}h</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Max occurrences</span>
                  <span className="font-medium">{schedule.maxOccurrences ?? 'Unlimited (2y horizon)'}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Start</span>
                  <span className="font-medium">{formatDate(schedule.startDate)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">End</span>
                  <span className="font-medium">{schedule.endDate ? formatDate(schedule.endDate) : '—'}</span>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <ReceiptText className="h-4 w-4 text-slate-400" /> Executed payments
              </CardTitle>
            </CardHeader>
            <CardContent className="pt-0">
              {historyQuery.isLoading ? (
                <Skeleton className="h-20" />
              ) : history.length === 0 ? (
                <p className="rounded-xl bg-slate-50 p-3 text-xs text-slate-500">No occurrences have executed yet.</p>
              ) : (
                <div className="space-y-2">
                  {history.map((payment) => (
                    <Link key={payment.id} to={`/transactions/${payment.id}`} className="flex items-center justify-between rounded-xl border border-slate-100 p-3 hover:bg-slate-50">
                      <div>
                        <p className="font-mono text-xs font-medium text-slate-700">{payment.reference}</p>
                        <p className="text-[11px] text-slate-400">{formatDateTime(payment.createdAt)}</p>
                      </div>
                      <div className="text-right">
                        <p className="text-sm font-semibold">{formatMoney(payment.amount)}</p>
                        <StatusBadge status={payment.status} />
                      </div>
                    </Link>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </div>

      <div className="mt-5 grid gap-3 rounded-2xl border border-slate-200 bg-white p-4 text-xs text-slate-500 sm:grid-cols-3">
        <p className="flex items-start gap-2"><CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-500" /> Each occurrence has a deterministic idempotency key.</p>
        <p className="flex items-start gap-2"><Clock3 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-brand-500" /> A leased worker claims occurrences, so two workers cannot execute the same one.</p>
        <p className="flex items-start gap-2"><ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-violet-500" /> Failures release reservations and retry with backoff.</p>
      </div>

      <ScheduleDialog open={editOpen} onOpenChange={setEditOpen} schedule={schedule} />

      <Dialog
        open={cancelOpen}
        onOpenChange={setCancelOpen}
        title="Cancel this schedule?"
        description="Pending occurrences are cancelled and any reserved funds are released. Completed payments are untouched."
        footer={
          <>
            <Button variant="outline" onClick={() => setCancelOpen(false)}>
              Keep schedule
            </Button>
            <Button variant="danger" loading={action.isPending} onClick={() => action.mutate('cancel')}>
              Cancel schedule
            </Button>
          </>
        }
      >
        <div className="rounded-xl bg-rose-50 p-3.5 text-sm text-rose-700">
          This stops all future payments for <span className="font-semibold">{schedule.title}</span>.
        </div>
      </Dialog>
    </div>
  );
}
