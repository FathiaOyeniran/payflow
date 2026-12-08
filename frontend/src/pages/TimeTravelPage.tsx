import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CalendarDays,
  CheckCircle2,
  Clock3,
  FastForward,
  FlaskConical,
  History,
  Landmark,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Scale,
  Send,
  ShieldCheck,
  Wallet,
  Zap,
} from 'lucide-react';
import { api, errorMessage } from '@/lib/api';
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
  Field,
  Input,
  PageHeader,
  Select,
  Skeleton,
  Switch,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@/components/ui';
import { useToast } from '@/components/toast';

interface DevState {
  simulatedNow: string | null;
  realNow: string;
  offsetMs: string | number;
  providerDown: boolean;
  forceInsufficientFunds: boolean;
  pauseWorker: boolean;
  allowSelfApproval: boolean;
}

interface ExecutionLog {
  id: string;
  level: string;
  message: string;
  metadata?: Record<string, unknown> | null;
  createdAt: string;
}

interface AdminUserOption {
  id: string;
  fullName: string;
  email: string;
}

interface AdvanceInput {
  days?: number;
  weeks?: number;
  months?: number;
  customDate?: string;
}

export function TimeTravelPage() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const [advance, setAdvance] = React.useState({ days: 0, weeks: 0, months: 0, customDate: '' });
  const [topUp, setTopUp] = React.useState({ userId: '', amount: '' });
  const [logCount, setLogCount] = React.useState(60);

  const stateQuery = useQuery({
    queryKey: ['dev', 'state'],
    queryFn: async () => (await api.get<DevState>('/dev/state')).data,
  });

  const usersQuery = useQuery({
    queryKey: ['admin', 'users-options'],
    queryFn: async () => (await api.get<AdminUserOption[]>('/admin/users?pageSize=100')).data,
  });

  const logsQuery = useQuery({
    queryKey: ['dev', 'logs', logCount],
    queryFn: async () => (await api.get<ExecutionLog[]>(`/dev/logs?take=${logCount}`)).data,
  });

  const invalidate = React.useCallback(() => {
    void stateQuery.refetch();
    void logsQuery.refetch();
    void queryClient.invalidateQueries({ queryKey: ['wallet'] });
    void queryClient.invalidateQueries({ queryKey: ['transactions'] });
    void queryClient.invalidateQueries({ queryKey: ['schedules'] });
    void queryClient.invalidateQueries({ queryKey: ['admin'] });
    void queryClient.invalidateQueries({ queryKey: ['notifications'] });
  }, [queryClient, stateQuery, logsQuery]);

  const advanceMutation = useMutation({
    mutationFn: async (input?: AdvanceInput) => {
      const values = input ?? advance;
      const body: Record<string, unknown> = {};
      if (values.customDate) body.customDate = values.customDate;
      else {
        if (values.days) body.days = values.days;
        if (values.weeks) body.weeks = values.weeks;
        if (values.months) body.months = values.months;
      }
      return (await api.post<DevState>('/dev/advance', body)).data;
    },
    onSuccess: (state) => {
      toast.success('Clock advanced', state.simulatedNow ? `Now ${formatDateTime(state.simulatedNow)}` : 'Realtime restored');
      invalidate();
    },
    onError: (error) => toast.error('Could not advance time', errorMessage(error)),
  });

  const useAction = (path: string, message: string) =>
    useMutation({
      mutationFn: async () => (await api.post(path, {})).data,
      onSuccess: (data) => {
        const claimed = data && typeof data === 'object' && 'claimed' in data ? Number((data as { claimed: number }).claimed) : 0;
        toast.success(message, claimed > 0 ? `${claimed} occurrence(s) claimed` : undefined);
        invalidate();
      },
      onError: (error) => toast.error('Action failed', errorMessage(error)),
    });

  const reset = useAction('/dev/reset-time', 'Time reset');
  const trigger = useAction('/dev/trigger', 'Scheduler triggered');
  const retry = useAction('/dev/retry', 'Retry sweep complete');
  const replay = useAction('/dev/replay-webhook', 'Webhooks replayed');
  const ledgerCheck = useAction('/dev/ledger-check', 'Ledger verified');

  const flagMutation = useMutation({
    mutationFn: async ({ path, value }: { path: string; value: boolean }) => (await api.post(path, { value })).data,
    onSuccess: (_data, variables) => {
      toast.success('Simulation flag updated');
      void variables.path;
      invalidate();
    },
    onError: (error) => toast.error('Could not update flag', errorMessage(error)),
  });

  const topUpMutation = useMutation({
    mutationFn: async () => (await api.post('/dev/top-up', { userId: topUp.userId, amount: topUp.amount })).data,
    onSuccess: () => {
      toast.success('Wallet topped up', `${formatMoney(topUp.amount)} credited for testing.`);
      setTopUp({ userId: '', amount: '' });
      invalidate();
    },
    onError: (error) => toast.error('Top-up failed', errorMessage(error)),
  });

  const state = stateQuery.data;
  const busy =
    advanceMutation.isPending || reset.isPending || trigger.isPending || retry.isPending || replay.isPending || topUpMutation.isPending;

  const flags = state
    ? [
        {
          key: 'providerDown',
          path: '/dev/provider-down',
          label: 'Provider outage',
          hint: 'Force external provider calls to fail so retry paths are exercised.',
          icon: Landmark,
          value: state.providerDown,
        },
        {
          key: 'forceInsufficientFunds',
          path: '/dev/insufficient-funds',
          label: 'Force insufficient funds',
          hint: 'Make wallet debits fail even when a balance is available.',
          icon: Wallet,
          value: state.forceInsufficientFunds,
        },
        {
          key: 'pauseWorker',
          path: '/dev/pause-worker',
          label: 'Pause scheduler',
          hint: 'Stop automatic claim/processing until resumed.',
          icon: Pause,
          value: state.pauseWorker,
        },
        {
          key: 'allowSelfApproval',
          path: '/dev/allow-self-approval',
          label: 'Allow self approval',
          hint: 'Bypass maker-checker separation for testing only.',
          icon: ShieldCheck,
          value: state.allowSelfApproval,
        },
      ]
    : [];

  return (
    <div>
      <PageHeader
        title="Time travel simulator"
        description="Advance the simulated clock and force failure conditions. Every action calls the real scheduling, payment and ledger services."
        actions={
          <Button variant="outline" onClick={() => reset.mutate()} loading={reset.isPending} disabled={busy}>
            <RotateCcw className="h-4 w-4" /> Reset simulation
          </Button>
        }
      />

      <Alert tone="warning" title="Developer tool" className="mb-5">
        This page is restricted to administrators and disabled when the server runs in production mode. No real money moves.
      </Alert>

      {stateQuery.isLoading || !state ? (
        <div className="grid gap-4 md:grid-cols-3">
          <Skeleton className="h-32" /><Skeleton className="h-32" /><Skeleton className="h-32" />
        </div>
      ) : stateQuery.isError ? (
        <ErrorState message="Simulation state could not be loaded." onRetry={() => stateQuery.refetch()} />
      ) : (
        <>
          <div className="grid gap-4 md:grid-cols-3">
            <Card className="p-5">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="text-sm font-medium text-slate-500">Simulated time</p>
                  <p className="mt-1.5 text-xl font-bold text-slate-900">
                    {state.simulatedNow ? formatDateTime(state.simulatedNow) : 'Realtime'}
                  </p>
                  <p className="mt-1 text-xs text-slate-400">
                    {state.simulatedNow ? new Date(state.simulatedNow).toLocaleDateString('en-NG') : 'Following system clock'}
                  </p>
                </div>
                <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-violet-50 text-violet-600">
                  <Clock3 className="h-[18px] w-[18px]" />
                </div>
              </div>
            </Card>
            <Card className="p-5">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="text-sm font-medium text-slate-500">Real time</p>
                  <p className="mt-1.5 text-xl font-bold text-slate-900">{formatDateTime(state.realNow)}</p>
                  <p className="mt-1 text-xs text-slate-400">Host system clock</p>
                </div>
                <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-100 text-slate-500">
                  <CalendarDays className="h-[18px] w-[18px]" />
                </div>
              </div>
            </Card>
            <Card className="p-5">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="text-sm font-medium text-slate-500">Worker status</p>
                  <p className="mt-1.5 text-xl font-bold text-slate-900">{state.pauseWorker ? 'Paused' : 'Running'}</p>
                  <p className="mt-1 text-xs text-slate-400">Offset {String(state.offsetMs)} ms</p>
                </div>
                <div className={`flex h-9 w-9 items-center justify-center rounded-xl ${state.pauseWorker ? 'bg-amber-50 text-amber-600' : 'bg-emerald-50 text-emerald-600'}`}>
                  {state.pauseWorker ? <Pause className="h-[18px] w-[18px]" /> : <Play className="h-[18px] w-[18px]" />}
                </div>
              </div>
            </Card>
          </div>

          <Tabs defaultValue="clock" className="mt-6">
            <TabsList>
              <TabsTrigger value="clock">Advance time</TabsTrigger>
              <TabsTrigger value="flags">Failure flags</TabsTrigger>
              <TabsTrigger value="actions">Service actions</TabsTrigger>
              <TabsTrigger value="logs">Execution log</TabsTrigger>
            </TabsList>

            <TabsContent value="clock">
              <div className="grid gap-5 lg:grid-cols-2">
                <Card>
                  <CardHeader>
                    <div>
                      <CardTitle className="flex items-center gap-2"><FastForward className="h-4 w-4 text-slate-400" /> Jump forward</CardTitle>
                      <p className="mt-0.5 text-sm text-slate-500">Relative advance applied to the current simulated time.</p>
                    </div>
                  </CardHeader>
                  <CardContent className="pt-0">
                    <div className="grid gap-3 sm:grid-cols-3">
                      <Field label="Days">
                        <Input type="number" min={0} value={advance.days || ''} placeholder="0" onChange={(event) => setAdvance((v) => ({ ...v, days: Number(event.target.value) }))} />
                      </Field>
                      <Field label="Weeks">
                        <Input type="number" min={0} value={advance.weeks || ''} placeholder="0" onChange={(event) => setAdvance((v) => ({ ...v, weeks: Number(event.target.value) }))} />
                      </Field>
                      <Field label="Months">
                        <Input type="number" min={0} value={advance.months || ''} placeholder="0" onChange={(event) => setAdvance((v) => ({ ...v, months: Number(event.target.value) }))} />
                      </Field>
                    </div>
                    <Field label="Or set exact date/time" hint="An exact value overrides the relative fields.">
                      <Input type="datetime-local" value={advance.customDate} onChange={(event) => setAdvance((v) => ({ ...v, customDate: event.target.value }))} />
                    </Field>
                    <div className="mt-2 flex flex-wrap gap-2">
                      <Button onClick={() => advanceMutation.mutate()} loading={advanceMutation.isPending} disabled={busy}>
                        <Zap className="h-4 w-4" /> Advance clock
                      </Button>
                      {[1, 7, 30].map((days) => (
                        <Button
                          key={days}
                          variant="outline"
                          size="sm"
                          disabled={busy}
                          onClick={() => {
                            setAdvance({ days, weeks: 0, months: 0, customDate: '' });
                            advanceMutation.mutate({ days });
                          }}
                        >
                          +{days}d
                        </Button>
                      ))}
                    </div>
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader>
                    <div>
                      <CardTitle className="flex items-center gap-2"><FlaskConical className="h-4 w-4 text-slate-400" /> Scenario shortcuts</CardTitle>
                      <p className="mt-0.5 text-sm text-slate-500">Common time-travel scenarios for recurrence and installment testing.</p>
                    </div>
                  </CardHeader>
                  <CardContent className="pt-0">
                    <div className="space-y-2">
                      {[
                        { label: 'Next month', days: 0, weeks: 0, months: 1 },
                        { label: 'Leap year boundary', days: 0, weeks: 0, months: 12 },
                        { label: 'Week of payments', days: 7, weeks: 0, months: 0 },
                      ].map((scenario) => (
                        <button
                          key={scenario.label}
                          className="flex w-full items-center justify-between rounded-xl border border-slate-100 px-3.5 py-3 text-left transition hover:border-brand-200 hover:bg-brand-50/40"
                          onClick={() => {
                            setAdvance({ days: scenario.days, weeks: scenario.weeks, months: scenario.months, customDate: '' });
                            toast.info('Scenario selected', `Set ${scenario.label.toLowerCase()} then press Advance clock.`);
                          }}
                        >
                          <span className="text-sm font-medium text-slate-700">{scenario.label}</span>
                          <span className="text-xs text-slate-400">
                            {scenario.months ? `${scenario.months} month(s)` : `${scenario.days} day(s)`}
                          </span>
                        </button>
                      ))}
                    </div>
                    <p className="mt-3 text-xs text-slate-400">
                      After advancing, press <span className="font-semibold">Trigger scheduler</span> to process due occurrences immediately.
                    </p>
                  </CardContent>
                </Card>
              </div>
            </TabsContent>

            <TabsContent value="flags">
              <div className="grid gap-4 md:grid-cols-2">
                {flags.map((flag) => (
                  <Card key={flag.key} className="p-5">
                    <div className="flex items-start justify-between gap-4">
                      <div className="flex items-start gap-3">
                        <div className={`flex h-9 w-9 items-center justify-center rounded-xl ${flag.value ? 'bg-rose-50 text-rose-600' : 'bg-slate-100 text-slate-500'}`}>
                          <flag.icon className="h-[18px] w-[18px]" />
                        </div>
                        <div>
                          <p className="text-sm font-semibold text-slate-800">{flag.label}</p>
                          <p className="mt-0.5 text-xs text-slate-500">{flag.hint}</p>
                        </div>
                      </div>
                      <Switch
                        checked={flag.value}
                        disabled={flagMutation.isPending || busy}
                        onCheckedChange={(value) => flagMutation.mutate({ path: flag.path, value })}
                      />
                    </div>
                  </Card>
                ))}
              </div>
              <Alert tone="info" title="How failures are handled" className="mt-4">
                Failed executions create retryable occurrences and payment records with captured failure reasons. Re-enable the flag,
                top up the wallet if needed, then run the retry sweep to verify recovery.
              </Alert>
            </TabsContent>

            <TabsContent value="actions">
              <div className="grid gap-5 lg:grid-cols-2">
                <Card>
                  <CardHeader>
                    <CardTitle className="flex items-center gap-2"><Send className="h-4 w-4 text-slate-400" /> Scheduler & recovery</CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-3 pt-0">
                    <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-100 p-3.5">
                      <div>
                        <p className="text-sm font-semibold text-slate-800">Run scheduler once</p>
                        <p className="text-xs text-slate-500">Claim and process all due occurrences immediately.</p>
                      </div>
                      <Button size="sm" onClick={() => trigger.mutate()} loading={trigger.isPending} disabled={busy}>Trigger</Button>
                    </div>
                    <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-100 p-3.5">
                      <div>
                        <p className="text-sm font-semibold text-slate-800">Retry eligible payments</p>
                        <p className="text-xs text-slate-500">Process failed payments whose retry window has elapsed.</p>
                      </div>
                      <Button size="sm" variant="outline" onClick={() => retry.mutate()} loading={retry.isPending} disabled={busy}>Retry</Button>
                    </div>
                    <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-100 p-3.5">
                      <div>
                        <p className="text-sm font-semibold text-slate-800">Replay webhooks</p>
                        <p className="text-xs text-slate-500">Re-deliver recent provider events to test idempotency.</p>
                      </div>
                      <Button size="sm" variant="outline" onClick={() => replay.mutate()} loading={replay.isPending} disabled={busy}>Replay</Button>
                    </div>
                    <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-100 p-3.5">
                      <div>
                        <p className="text-sm font-semibold text-slate-800">Verify ledger</p>
                        <p className="text-xs text-slate-500">Check that every ledger transaction is zero-sum.</p>
                      </div>
                      <Button size="sm" variant="outline" onClick={() => ledgerCheck.mutate()} loading={ledgerCheck.isPending} disabled={busy}>Check</Button>
                    </div>
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader>
                    <CardTitle className="flex items-center gap-2"><Wallet className="h-4 w-4 text-slate-400" /> Test top-up</CardTitle>
                    <p className="text-sm text-slate-500">Credit any simulated wallet to recover from insufficient-funds scenarios.</p>
                  </CardHeader>
                  <CardContent className="pt-0">
                    <form
                      className="space-y-3"
                      onSubmit={(event) => {
                        event.preventDefault();
                        topUpMutation.mutate();
                      }}
                    >
                      <Field label="Account">
                        <Select value={topUp.userId} onChange={(event) => setTopUp((v) => ({ ...v, userId: event.target.value }))} required>
                          <option value="">Select an account</option>
                          {usersQuery.data?.map((user) => (
                            <option key={user.id} value={user.id}>{user.fullName} — {user.email}</option>
                          ))}
                        </Select>
                      </Field>
                      <Field label="Amount (₦)" hint="Enter naira; the API converts to kobo.">
                        <Input
                          inputMode="decimal"
                          placeholder="10000"
                          value={topUp.amount}
                          onChange={(event) => setTopUp((v) => ({ ...v, amount: event.target.value }))}
                          required
                        />
                      </Field>
                      <Button type="submit" loading={topUpMutation.isPending} disabled={busy}>
                        <Wallet className="h-4 w-4" /> Credit wallet
                      </Button>
                    </form>
                  </CardContent>
                </Card>
              </div>
            </TabsContent>

            <TabsContent value="logs">
              <Card>
                <CardHeader>
                  <div>
                    <CardTitle className="flex items-center gap-2"><History className="h-4 w-4 text-slate-400" /> Execution log</CardTitle>
                    <p className="mt-0.5 text-sm text-slate-500">Chronological record of simulation and scheduler events.</p>
                  </div>
                  <Select value={String(logCount)} onChange={(event) => setLogCount(Number(event.target.value))} className="w-32">
                    <option value="20">Last 20</option>
                    <option value="60">Last 60</option>
                    <option value="200">Last 200</option>
                  </Select>
                </CardHeader>
                <CardContent className="pt-0">
                  {logsQuery.isLoading ? (
                    <Skeleton className="h-60" />
                  ) : (logsQuery.data?.length ?? 0) === 0 ? (
                    <EmptyState title="No execution events" description="Advance time or trigger the scheduler to produce events." icon={History} />
                  ) : (
                    <div className="max-h-[560px] space-y-2 overflow-y-auto pr-1">
                      {logsQuery.data?.map((log) => (
                        <div key={log.id} className="flex gap-3 rounded-xl border border-slate-100 p-3">
                          <Badge tone={log.level === 'ERROR' ? 'danger' : log.level === 'WARN' ? 'warning' : 'neutral'}>
                            {log.level}
                          </Badge>
                          <div className="min-w-0 flex-1">
                            <p className="text-sm text-slate-700">{log.message}</p>
                            {log.metadata ? (
                              <p className="mt-0.5 truncate font-mono text-[11px] text-slate-400">{JSON.stringify(log.metadata)}</p>
                            ) : null}
                          </div>
                          <span className="whitespace-nowrap text-[11px] text-slate-400">{formatDateTime(log.createdAt)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>
            </TabsContent>
          </Tabs>

          <div className="mt-5 flex flex-wrap items-center gap-2 rounded-2xl border border-slate-200 bg-white p-4 text-xs text-slate-500">
            <CheckCircle2 className="h-4 w-4 text-emerald-500" />
            <span>State is persisted in the database, so simulated time survives API restarts.</span>
            <Badge tone="brand">{titleCase(state.pauseWorker ? 'paused' : 'active')}</Badge>
            <Scale className="ml-auto h-4 w-4 text-slate-400" />
            <button className="font-medium text-brand-600 hover:underline" onClick={() => ledgerCheck.mutate()}>Verify ledger integrity</button>
            <RotateCw className="h-3.5 w-3.5 text-slate-400" />
          </div>
        </>
      )}
    </div>
  );
}
