import * as React from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarPlus, Info } from 'lucide-react';
import { api, errorMessage } from '@/lib/api';
import type { Beneficiary, Schedule } from '@/lib/types';
import { formatMoney, titleCase, toDateTimeLocal } from '@/lib/format';
import { Button, Dialog, Field, Input, Select, Switch, Textarea } from '@/components/ui';
import { useToast } from '@/components/toast';
import { cn } from '@/lib/utils';

const FREQUENCIES = ['ONE_TIME', 'DAILY', 'WEEKLY', 'MONTHLY', 'LAST_FRIDAY', 'CUSTOM'];
const CATEGORIES = ['RENT', 'SALARY', 'SCHOOL_FEES', 'BILLS', 'SUPPLIERS', 'FAMILY', 'SUBSCRIPTIONS', 'LOAN', 'OTHER'];
const WEEKDAYS = [
  { value: 1, label: 'Mon' },
  { value: 2, label: 'Tue' },
  { value: 3, label: 'Wed' },
  { value: 4, label: 'Thu' },
  { value: 5, label: 'Fri' },
  { value: 6, label: 'Sat' },
  { value: 7, label: 'Sun' },
];

const schema = z
  .object({
    beneficiaryId: z.string().optional(),
    title: z.string().min(2, 'Give this schedule a title').max(150),
    description: z.string().max(500).optional(),
    category: z.string().min(1),
    amount: z.string().min(1, 'Enter an amount').refine((value) => Number(value) > 0, 'Amount must be positive'),
    frequency: z.string().min(1),
    interval: z.string().optional(),
    startDate: z.string().min(1, 'Choose a start date'),
    endDate: z.string().optional(),
    maxOccurrences: z.string().optional(),
    notifyBeforeHours: z.string().optional(),
    reserveFunds: z.boolean(),
  })
  .superRefine((data, ctx) => {
    if (data.frequency === 'CUSTOM' && (!data.interval || Number(data.interval) < 1)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['interval'], message: 'Choose a valid weekday' });
    }
  });

type FormValues = z.infer<typeof schema>;

export function ScheduleDialog({
  open,
  onOpenChange,
  schedule,
  defaultBeneficiaryId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  schedule?: Schedule | null;
  defaultBeneficiaryId?: string;
}) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const isEdit = Boolean(schedule);
  const [customDays, setCustomDays] = React.useState<number[]>([]);

  const { data: beneficiaries } = useQuery({
    queryKey: ['beneficiaries', 'verified'],
    queryFn: async () =>
      (await api.get<Beneficiary[]>('/beneficiaries?pageSize=100')).data.filter((item) => item.verificationStatus === 'VERIFIED'),
    enabled: open && !isEdit,
  });

  const form = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: {
      beneficiaryId: defaultBeneficiaryId ?? '',
      title: '',
      description: '',
      category: 'OTHER',
      amount: '',
      frequency: 'MONTHLY',
      interval: '1',
      startDate: toDateTimeLocal(),
      endDate: '',
      maxOccurrences: '',
      notifyBeforeHours: '24',
      reserveFunds: true,
    },
  });

  React.useEffect(() => {
    if (!open) return;
    if (schedule) {
      form.reset({
        beneficiaryId: schedule.beneficiaryId,
        title: schedule.title,
        description: schedule.description ?? '',
        category: schedule.category,
        amount: String(Number(schedule.amount) / 100),
        frequency: schedule.frequency,
        interval: String(schedule.customDays ? (JSON.parse(schedule.customDays) as number[])[0] ?? 1 : schedule.interval),
        startDate: toDateTimeLocal(schedule.startDate),
        endDate: schedule.endDate ? toDateTimeLocal(schedule.endDate) : '',
        maxOccurrences: schedule.maxOccurrences ? String(schedule.maxOccurrences) : '',
        notifyBeforeHours: String(schedule.notifyBeforeHours ?? 24),
        reserveFunds: schedule.reserveFunds,
      });
      setCustomDays(schedule.customDays ? (JSON.parse(schedule.customDays) as number[]) : []);
    } else {
      form.reset({
        beneficiaryId: defaultBeneficiaryId ?? '',
        title: '',
        description: '',
        category: 'OTHER',
        amount: '',
        frequency: 'MONTHLY',
        interval: '1',
        startDate: toDateTimeLocal(),
        endDate: '',
        maxOccurrences: '',
        notifyBeforeHours: '24',
        reserveFunds: true,
      });
      setCustomDays([]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, schedule, defaultBeneficiaryId]);

  const mutation = useMutation({
    mutationFn: async (values: FormValues) => {
      const payload: Record<string, unknown> = {
        title: values.title,
        description: values.description || undefined,
        category: values.category,
        amount: values.amount,
        frequency: values.frequency,
        startDate: new Date(values.startDate).toISOString(),
        endDate: values.endDate ? new Date(values.endDate).toISOString() : undefined,
        maxOccurrences: values.maxOccurrences ? Number(values.maxOccurrences) : undefined,
        notifyBeforeHours: values.notifyBeforeHours ? Number(values.notifyBeforeHours) : undefined,
        reserveFunds: values.reserveFunds,
      };
      if (values.frequency === 'CUSTOM') {
        payload.customDays = customDays.length ? customDays : [Number(values.interval)];
      }
      if (!isEdit) payload.beneficiaryId = values.beneficiaryId;

      const response = schedule
        ? await api.patch<Schedule>(`/schedules/${schedule.id}`, payload)
        : await api.post<Schedule>('/schedules', payload);
      return response.data;
    },
    onSuccess: (data) => {
      if (data.status === 'PENDING') {
        toast.info('Schedule saved, awaiting funds', 'Top up your wallet to activate the first occurrence.');
      } else {
        toast.success(isEdit ? 'Schedule updated' : 'Schedule created', `${data.title} is ${data.status.toLowerCase()}.`);
      }
      void queryClient.invalidateQueries({ queryKey: ['schedules'] });
      void queryClient.invalidateQueries({ queryKey: ['wallet'] });
      onOpenChange(false);
    },
    onError: (error) => toast.error(isEdit ? 'Could not update schedule' : 'Could not create schedule', errorMessage(error)),
  });

  const frequency = form.watch('frequency');

  const toggleDay = (day: number) => {
    setCustomDays((current) => (current.includes(day) ? current.filter((value) => value !== day) : [...current, day].sort()));
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title={isEdit ? 'Edit schedule' : 'Create a scheduled payment'}
      description={
        isEdit
          ? 'Future unclaimed occurrences are regenerated. Occurrences already claimed by the worker are never edited.'
          : 'Occurrences are generated deterministically in the schedule timezone, including month-end and leap-year handling.'
      }
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button form="schedule-form" type="submit" loading={mutation.isPending}>
            <CalendarPlus className="h-4 w-4" />
            {isEdit ? 'Save schedule' : `Schedule ${form.watch('amount') ? formatMoney(Number(form.watch('amount')) * 100) : ''}`}
          </Button>
        </>
      }
    >
      <form id="schedule-form" className="space-y-4" onSubmit={form.handleSubmit((values) => mutation.mutate(values))}>
        {!isEdit ? (
          <Field label="Beneficiary" error={form.formState.errors.beneficiaryId?.message} hint="Only verified beneficiaries can be scheduled.">
            <Select {...form.register('beneficiaryId')}>
              <option value="">Select a beneficiary</option>
              {beneficiaries?.map((beneficiary) => (
                <option key={beneficiary.id} value={beneficiary.id}>
                  {beneficiary.name} · {titleCase(beneficiary.category)}
                </option>
              ))}
            </Select>
          </Field>
        ) : (
          <div className="rounded-xl bg-slate-50 p-3 text-sm text-slate-600">
            Beneficiary: <span className="font-semibold text-slate-800">{schedule?.beneficiary?.name ?? 'Snapshot'}</span>
            <span className="ml-2 text-xs text-slate-400">Recipient snapshots are fixed per schedule.</span>
          </div>
        )}

        <Field label="Title" error={form.formState.errors.title?.message}>
          <Input placeholder="Monthly rent" {...form.register('title')} />
        </Field>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Category" error={form.formState.errors.category?.message}>
            <Select {...form.register('category')}>
              {CATEGORIES.map((category) => (
                <option key={category} value={category}>
                  {titleCase(category)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Amount (NGN)" error={form.formState.errors.amount?.message}>
            <Input inputMode="decimal" placeholder="250,000.00" {...form.register('amount')} />
          </Field>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Frequency" error={form.formState.errors.frequency?.message}>
            <Select {...form.register('frequency')}>
              {FREQUENCIES.map((item) => (
                <option key={item} value={item}>
                  {titleCase(item)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Start date & time" error={form.formState.errors.startDate?.message}>
            <Input type="datetime-local" {...form.register('startDate')} />
          </Field>
        </div>

        {frequency === 'CUSTOM' ? (
          <Field label="Execution weekdays" hint="Select at least one weekday. Occurrences run at the start date's time.">
            <div className="flex flex-wrap gap-2">
              {WEEKDAYS.map((day) => (
                <button
                  key={day.value}
                  type="button"
                  onClick={() => toggleDay(day.value)}
                  className={cn(
                    'focus-ring rounded-lg border px-3 py-1.5 text-xs font-semibold transition',
                    customDays.includes(day.value)
                      ? 'border-brand-400 bg-brand-50 text-brand-700'
                      : 'border-slate-200 text-slate-500 hover:bg-slate-50',
                  )}
                >
                  {day.label}
                </button>
              ))}
            </div>
          </Field>
        ) : null}

        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="End date (optional)" error={form.formState.errors.endDate?.message}>
            <Input type="datetime-local" {...form.register('endDate')} />
          </Field>
          <Field label="Max occurrences" error={form.formState.errors.maxOccurrences?.message}>
            <Input type="number" min={1} max={1000} placeholder="12" {...form.register('maxOccurrences')} />
          </Field>
          <Field label="Notify before (hours)" error={form.formState.errors.notifyBeforeHours?.message}>
            <Input type="number" min={0} max={720} {...form.register('notifyBeforeHours')} />
          </Field>
        </div>

        <Field label="Description (optional)" error={form.formState.errors.description?.message}>
          <Textarea rows={2} placeholder="What should this payment cover?" {...form.register('description')} />
        </Field>

        <div className="flex items-center justify-between rounded-xl border border-slate-200 p-3.5">
          <div className="flex gap-2.5">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-brand-500" />
            <div>
              <p className="text-sm font-semibold text-slate-800">Reserve funds for the next occurrence</p>
              <p className="text-xs text-slate-500">Locks the first amount in your reserved balance so execution cannot fail for lack of funds.</p>
            </div>
          </div>
          <Switch checked={form.watch('reserveFunds')} onCheckedChange={(value) => form.setValue('reserveFunds', value)} />
        </div>
      </form>
    </Dialog>
  );
}
