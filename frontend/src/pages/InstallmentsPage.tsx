import * as React from 'react';
import { Link } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarRange, ChevronRight, ListChecks, Plus } from 'lucide-react';
import { api, errorMessage } from '@/lib/api';
import type { Beneficiary, InstallmentPlan } from '@/lib/types';
import { formatDate, formatMoney, titleCase, toDateTimeLocal } from '@/lib/format';
import { toKobo } from '@/lib/utils';
import {
  Button,
  Card,
  CardContent,
  Dialog,
  EmptyState,
  ErrorState,
  Field,
  Input,
  PageHeader,
  Select,
  StatusBadge,
  Switch,
  Textarea,
} from '@/components/ui';
import { useToast } from '@/components/toast';

const schema = z.object({
  beneficiaryId: z.string().min(1, 'Choose a beneficiary'),
  title: z.string().min(2, 'Give this plan a title'),
  description: z.string().optional(),
  totalAmount: z.string().min(1, 'Enter the total amount').refine((value) => Number(value) > 0, 'Amount must be positive'),
  count: z.string().min(1).refine((value) => Number(value) >= 2 && Number(value) <= 60, 'Use between 2 and 60 installments'),
  frequency: z.enum(['DAILY', 'WEEKLY', 'MONTHLY', 'LAST_FRIDAY']),
  startDate: z.string().min(1, 'Choose a start date'),
  reserveFunds: z.boolean(),
});

type FormValues = z.infer<typeof schema>;

function CreatePlanDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const toast = useToast();
  const queryClient = useQueryClient();

  const { data: beneficiaries } = useQuery({
    queryKey: ['beneficiaries', 'verified'],
    queryFn: async () =>
      (await api.get<Beneficiary[]>('/beneficiaries?pageSize=100')).data.filter((item) => item.verificationStatus === 'VERIFIED'),
    enabled: open,
  });

  const form = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: {
      beneficiaryId: '',
      title: '',
      description: '',
      totalAmount: '',
      count: '6',
      frequency: 'MONTHLY',
      startDate: toDateTimeLocal(),
      reserveFunds: true,
    },
  });

  React.useEffect(() => {
    if (open) {
      form.reset({
        beneficiaryId: beneficiaries?.[0]?.id ?? '',
        title: '',
        description: '',
        totalAmount: '',
        count: '6',
        frequency: 'MONTHLY',
        startDate: toDateTimeLocal(),
        reserveFunds: true,
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const mutation = useMutation({
    mutationFn: async (values: FormValues) => {
      const { data } = await api.post<InstallmentPlan>('/installments', {
        beneficiaryId: values.beneficiaryId,
        title: values.title,
        description: values.description || undefined,
        totalAmount: toKobo(values.totalAmount),
        count: Number(values.count),
        frequency: values.frequency,
        startDate: new Date(values.startDate).toISOString(),
        reserveFunds: values.reserveFunds,
      });
      return data;
    },
    onSuccess: (plan) => {
      toast.success('Installment plan created', `${plan.count} payments were scheduled for ${plan.title}.`);
      void queryClient.invalidateQueries({ queryKey: ['installments'] });
      void queryClient.invalidateQueries({ queryKey: ['schedules'] });
      void queryClient.invalidateQueries({ queryKey: ['wallet'] });
      onOpenChange(false);
    },
    onError: (error) => toast.error('Could not create plan', errorMessage(error)),
  });

  const total = Number(form.watch('totalAmount'));
  const count = Number(form.watch('count'));
  const per = total > 0 && count > 0 ? Math.round((total / count) * 100) : 0;

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title="Create installment plan"
      description="The total is split into deterministic installments, each backed by its own one-time schedule and reminder."
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button form="installment-form" type="submit" loading={mutation.isPending}>
            Create {count || 0} installments
          </Button>
        </>
      }
    >
      <form id="installment-form" className="space-y-4" onSubmit={form.handleSubmit((values) => mutation.mutate(values))}>
        <Field label="Beneficiary" error={form.formState.errors.beneficiaryId?.message} hint="Only verified beneficiaries can be selected.">
          <Select {...form.register('beneficiaryId')}>
            <option value="">Select a beneficiary</option>
            {beneficiaries?.map((beneficiary) => (
              <option key={beneficiary.id} value={beneficiary.id}>
                {beneficiary.name} · {titleCase(beneficiary.category)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Plan title" error={form.formState.errors.title?.message}>
          <Input placeholder="Annual rent installments" {...form.register('title')} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Total amount (NGN)" error={form.formState.errors.totalAmount?.message}>
            <Input inputMode="decimal" placeholder="600,000.00" {...form.register('totalAmount')} />
          </Field>
          <Field label="Number of installments" error={form.formState.errors.count?.message}>
            <Input type="number" min={2} max={60} {...form.register('count')} />
          </Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Frequency" error={form.formState.errors.frequency?.message}>
            <Select {...form.register('frequency')}>
              {['DAILY', 'WEEKLY', 'MONTHLY', 'LAST_FRIDAY'].map((frequency) => (
                <option key={frequency} value={frequency}>
                  {titleCase(frequency)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="First installment" error={form.formState.errors.startDate?.message}>
            <Input type="datetime-local" {...form.register('startDate')} />
          </Field>
        </div>
        {per > 0 ? (
          <div className="rounded-xl border border-brand-100 bg-brand-50/60 p-3.5 text-sm text-brand-800">
            Approximately <span className="font-bold">{formatMoney(per)}</span> per installment. The final installment absorbs
            any rounding remainder, so the plan always totals exactly {formatMoney(Math.round(total * 100))}.
          </div>
        ) : null}
        <Field label="Description (optional)" error={form.formState.errors.description?.message}>
          <Textarea rows={2} placeholder="What is this plan for?" {...form.register('description')} />
        </Field>
        <div className="flex items-center justify-between rounded-xl border border-slate-200 p-3.5">
          <div>
            <p className="text-sm font-semibold text-slate-800">Reserve each installment up front</p>
            <p className="text-xs text-slate-500">Requires enough available balance; otherwise the schedule waits for a top-up.</p>
          </div>
          <Switch checked={form.watch('reserveFunds')} onCheckedChange={(value) => form.setValue('reserveFunds', value)} />
        </div>
      </form>
    </Dialog>
  );
}

export function InstallmentsPage() {
  const [open, setOpen] = React.useState(false);

  const query = useQuery({
    queryKey: ['installments'],
    queryFn: async () => (await api.get<InstallmentPlan[]>('/installments')).data,
  });

  const plans = query.data ?? [];

  return (
    <div>
      <PageHeader
        title="Installment plans"
        description="Split larger obligations into scheduled payments. Each installment is independently tracked and reconciled."
        actions={
          <Button onClick={() => setOpen(true)}>
            <Plus className="h-4 w-4" /> New plan
          </Button>
        }
      />

      {query.isLoading ? (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 6 }).map((_, index) => (
            <Card key={index} className="h-48 animate-pulse bg-slate-100" />
          ))}
        </div>
      ) : query.isError ? (
        <ErrorState message="Installment plans could not be loaded." onRetry={() => query.refetch()} />
      ) : plans.length === 0 ? (
        <Card>
          <EmptyState
            title="No installment plans"
            description="Create a plan to break a large payment into manageable scheduled installments."
            icon={ListChecks}
            action={<Button size="sm" onClick={() => setOpen(true)}>Create a plan</Button>}
          />
        </Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {plans.map((plan) => {
            const progress = plan.count > 0 ? Math.round((plan.paidCount / plan.count) * 100) : 0;
            return (
              <Link key={plan.id} to={`/installments/${plan.id}`} className="group">
                <Card className="h-full p-5 transition group-hover:-translate-y-0.5 group-hover:border-brand-200 group-hover:shadow-lg">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-violet-50 text-violet-600">
                      <CalendarRange className="h-5 w-5" />
                    </div>
                    <StatusBadge status={plan.status} />
                  </div>
                  <p className="mt-3 font-semibold text-slate-900">{plan.title}</p>
                  <p className="text-xs text-slate-500">
                    {plan.beneficiary?.name ?? 'Beneficiary'} · {titleCase(plan.frequency)}
                  </p>
                  <div className="mt-4">
                    <div className="flex items-end justify-between">
                      <p className="text-xl font-bold text-slate-900">{formatMoney(plan.totalAmount)}</p>
                      <p className="text-xs text-slate-500">
                        {plan.paidCount}/{plan.count} paid
                      </p>
                    </div>
                    <div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-100">
                      <div className="h-full rounded-full bg-brand-500 transition-all" style={{ width: `${progress}%` }} />
                    </div>
                    <div className="mt-2 flex items-center justify-between text-xs text-slate-400">
                      <span>{formatMoney(plan.installmentAmount)} / installment</span>
                      <span className="inline-flex items-center gap-0.5 font-medium text-brand-600">
                        View <ChevronRight className="h-3.5 w-3.5" />
                      </span>
                    </div>
                  </div>
                  <p className="mt-3 text-[11px] text-slate-400">Starts {formatDate(plan.startDate)}</p>
                </Card>
              </Link>
            );
          })}
        </div>
      )}

      <CreatePlanDialog open={open} onOpenChange={setOpen} />
    </div>
  );
}
