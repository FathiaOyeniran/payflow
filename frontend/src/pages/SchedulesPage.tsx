import * as React from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, CalendarPlus, Eye, Pause, Play, Plus, RotateCw } from 'lucide-react';
import { api, errorMessage } from '@/lib/api';
import type { Schedule } from '@/lib/types';
import { formatDateTime, formatMoney, formatRelative, titleCase } from '@/lib/format';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  EmptyState,
  ErrorState,
  PageHeader,
  PaginationControls,
  Select,
  StatusBadge,
  TableSkeleton,
} from '@/components/ui';
import { useToast } from '@/components/toast';
import { ScheduleDialog } from '@/components/ScheduleDialog';
import { useAuth } from '@/context/AuthContext';

const STATUS_OPTIONS = ['', 'ACTIVE', 'PENDING', 'PAUSED', 'COMPLETED', 'CANCELLED'];

export function SchedulesPage() {
  const { user } = useAuth();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [status, setStatus] = React.useState('');
  const [page, setPage] = React.useState(1);
  const [dialogOpen, setDialogOpen] = React.useState(false);

  React.useEffect(() => setPage(1), [status]);

  const query = useQuery({
    queryKey: ['schedules', { status, page }],
    queryFn: async () => {
      const params = new URLSearchParams({ page: String(page), pageSize: '10' });
      if (status) params.set('status', status);
      const response = await api.get<Schedule[]>(`/schedules?${params.toString()}`);
      return { items: response.data, meta: response.meta };
    },
  });

  const runDue = useMutation({
    mutationFn: async () => (await api.post<{ processed: number }>('/schedules/run-due')).data,
    onSuccess: (data) => {
      toast.success('Scheduler tick complete', `${data.processed ?? 0} due occurrence(s) processed.`);
      void queryClient.invalidateQueries({ queryKey: ['schedules'] });
      void queryClient.invalidateQueries({ queryKey: ['transactions'] });
      void queryClient.invalidateQueries({ queryKey: ['wallet'] });
      void queryClient.invalidateQueries({ queryKey: ['notifications'] });
    },
    onError: (error) => toast.error('Scheduler tick failed', errorMessage(error)),
  });

  const toggle = useMutation({
    mutationFn: async ({ id, action }: { id: string; action: 'pause' | 'resume' }) => {
      const { data } = await api.post<Schedule>(`/schedules/${id}/${action}`);
      return data;
    },
    onSuccess: (data) => {
      toast.success(data.status === 'PAUSED' ? 'Schedule paused' : 'Schedule resumed', data.title);
      void queryClient.invalidateQueries({ queryKey: ['schedules'] });
    },
    onError: (error) => toast.error('Schedule action failed', errorMessage(error)),
  });

  const items = query.data?.items ?? [];

  return (
    <div>
      <PageHeader
        title="Scheduled payments"
        description="Recurring transfers with deterministic occurrence generation, timezone-aware dates and idempotent execution."
        actions={
          <>
            {user?.role === 'ADMIN' ? (
              <Button variant="outline" onClick={() => runDue.mutate()} loading={runDue.isPending}>
                <RotateCw className="h-4 w-4" /> Run due now
              </Button>
            ) : null}
            <Button onClick={() => setDialogOpen(true)}>
              <CalendarPlus className="h-4 w-4" /> New schedule
            </Button>
          </>
        }
      />

      <div className="mb-5 grid gap-4 sm:grid-cols-3">
        <Card className="p-4">
          <p className="text-xs font-medium text-slate-500">Active schedules</p>
          <p className="mt-1 text-xl font-bold text-slate-900">{items.filter((item) => item.status === 'ACTIVE').length}</p>
        </Card>
        <Card className="p-4">
          <p className="text-xs font-medium text-slate-500">Waiting for funds</p>
          <p className="mt-1 text-xl font-bold text-slate-900">{items.filter((item) => item.status === 'PENDING').length}</p>
        </Card>
        <Card className="p-4">
          <p className="text-xs font-medium text-slate-500">Paused</p>
          <p className="mt-1 text-xl font-bold text-slate-900">{items.filter((item) => item.status === 'PAUSED').length}</p>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <div>
            <CardTitle>Your schedules</CardTitle>
          </div>
          <Select value={status} onChange={(event) => setStatus(event.target.value)} className="w-44">
            {STATUS_OPTIONS.map((option) => (
              <option key={option} value={option}>
                {option ? titleCase(option) : 'All statuses'}
              </option>
            ))}
          </Select>
        </CardHeader>
        <CardContent className="pt-0">
          {query.isLoading ? (
            <TableSkeleton rows={6} cols={6} />
          ) : query.isError ? (
            <ErrorState message="Schedules could not be loaded." onRetry={() => query.refetch()} />
          ) : items.length === 0 ? (
            <EmptyState
              title="No schedules yet"
              description="Automate rent, school fees, subscriptions or payroll."
              icon={CalendarClock}
              action={
                <Button size="sm" onClick={() => setDialogOpen(true)}>
                  <Plus className="h-4 w-4" /> Create schedule
                </Button>
              }
            />
          ) : (
            <>
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Schedule</th>
                      <th>Beneficiary</th>
                      <th>Frequency</th>
                      <th>Next run</th>
                      <th>Status</th>
                      <th className="text-right">Amount</th>
                      <th className="text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((schedule) => (
                      <tr key={schedule.id}>
                        <td>
                          <Link to={`/schedules/${schedule.id}`} className="font-semibold text-slate-800 hover:text-brand-600">
                            {schedule.title}
                          </Link>
                          <p className="text-xs text-slate-400">
                            {titleCase(schedule.category)} · {schedule.timezone}
                          </p>
                        </td>
                        <td className="text-sm text-slate-600">{schedule.beneficiary?.name ?? '—'}</td>
                        <td className="text-xs text-slate-500">
                          {titleCase(schedule.frequency)}
                          {schedule.interval > 1 ? ` × ${schedule.interval}` : ''}
                        </td>
                        <td className="whitespace-nowrap">
                          <p className="text-sm text-slate-700">{schedule.nextRunAt ? formatDateTime(schedule.nextRunAt) : '—'}</p>
                          <p className="text-xs text-slate-400">{schedule.nextRunAt ? formatRelative(schedule.nextRunAt) : ''}</p>
                        </td>
                        <td><StatusBadge status={schedule.status} /></td>
                        <td className="text-right font-semibold text-slate-900">{formatMoney(schedule.amount)}</td>
                        <td>
                          <div className="flex items-center justify-end gap-1">
                            {['ACTIVE', 'PENDING'].includes(schedule.status) ? (
                              <Button variant="ghost" size="icon" title="Pause schedule" onClick={() => toggle.mutate({ id: schedule.id, action: 'pause' })}>
                                <Pause className="h-4 w-4" />
                              </Button>
                            ) : schedule.status === 'PAUSED' ? (
                              <Button variant="ghost" size="icon" title="Resume schedule" onClick={() => toggle.mutate({ id: schedule.id, action: 'resume' })}>
                                <Play className="h-4 w-4" />
                              </Button>
                            ) : null}
                            <Link to={`/schedules/${schedule.id}`}>
                              <Button variant="ghost" size="icon" title="Open schedule">
                                <Eye className="h-4 w-4" />
                              </Button>
                            </Link>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <PaginationControls
                page={query.data?.meta?.page ?? 1}
                totalPages={query.data?.meta?.totalPages ?? 1}
                total={query.data?.meta?.total ?? 0}
                onPageChange={setPage}
                label="schedules"
              />
            </>
          )}
        </CardContent>
      </Card>

      <ScheduleDialog open={dialogOpen} onOpenChange={setDialogOpen} />
    </div>
  );
}
