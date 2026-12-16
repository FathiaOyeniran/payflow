import * as React from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Landmark, ShieldCheck, Wallet } from 'lucide-react';
import { api, errorMessage } from '@/lib/api';
import type { Beneficiary, Payment } from '@/lib/types';
import { formatMoney } from '@/lib/format';
import { Button, Dialog, Field, Input, Select, Textarea, Alert } from '@/components/ui';
import { useToast } from '@/components/toast';

const transferSchema = z.object({
  beneficiaryId: z.string().min(1, 'Choose a beneficiary'),
  amount: z
    .string()
    .min(1, 'Enter an amount')
    .refine((value) => Number(value) > 0, 'Amount must be greater than zero'),
  description: z.string().max(300).optional(),
  pin: z.string().min(4, 'Enter your 4-digit PIN').max(6),
});

type TransferValues = z.infer<typeof transferSchema>;

export function TransferDialog({
  open,
  onOpenChange,
  preselectedBeneficiaryId,
  onSuccess,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  preselectedBeneficiaryId?: string;
  onSuccess?: () => void;
}) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const [result, setResult] = React.useState<Payment | null>(null);
  // One idempotency key per distinct submission: a double-click or a
  // retried request with the same details reuses the key so the server
  // returns the original payment instead of paying twice, while edited
  // details get a fresh key.
  const idempotencyRef = React.useRef<{ fingerprint: string; key: string } | null>(null);

  const { data: beneficiaries, isLoading } = useQuery({
    queryKey: ['beneficiaries', 'verified'],
    queryFn: async () =>
      (await api.get<Beneficiary[]>('/beneficiaries?pageSize=100')).data.filter((item) => item.verificationStatus === 'VERIFIED'),
    enabled: open,
  });

  const form = useForm<TransferValues>({
    resolver: zodResolver(transferSchema),
    defaultValues: { beneficiaryId: preselectedBeneficiaryId ?? '', amount: '', description: '', pin: '' },
  });

  const selected = beneficiaries?.find((item) => item.id === form.watch('beneficiaryId'));

  React.useEffect(() => {
    if (open) {
      setResult(null);
      form.reset({
        beneficiaryId: preselectedBeneficiaryId ?? beneficiaries?.[0]?.id ?? '',
        amount: '',
        description: '',
        pin: '',
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, preselectedBeneficiaryId, beneficiaries?.length]);

  const mutation = useMutation({
    mutationFn: async (values: TransferValues) => {
      const fingerprint = JSON.stringify([values.beneficiaryId, values.amount, values.description ?? '']);
      if (idempotencyRef.current?.fingerprint !== fingerprint) {
        idempotencyRef.current = { fingerprint, key: crypto.randomUUID() };
      }
      const { data } = await api.post<{ mode: string; payment: Payment }>(
        '/transfers',
        {
          beneficiaryId: values.beneficiaryId,
          amount: values.amount,
          description: values.description || undefined,
          pin: values.pin,
        },
        { headers: { 'Idempotency-Key': idempotencyRef.current.key } },
      );
      return data.payment;
    },
    onSuccess: (payment) => {
      // The submission is complete; the next send is a new payment and
      // must get a fresh key even if the details are identical.
      idempotencyRef.current = null;
      setResult(payment);
      form.reset({ ...form.getValues(), amount: '', pin: '' });
      void queryClient.invalidateQueries({ queryKey: ['wallet'] });
      void queryClient.invalidateQueries({ queryKey: ['transactions'] });
      void queryClient.invalidateQueries({ queryKey: ['notifications'] });
      if (payment.status === 'SUCCESS') {
        toast.success('Transfer completed', `${formatMoney(payment.amount)} sent successfully.`);
        onSuccess?.();
      } else {
        toast.error('Transfer failed', payment.failureReason ?? 'The provider declined this payment. You can retry from Transactions.');
      }
    },
    onError: (error) => toast.error('Transfer could not be created', errorMessage(error)),
  });

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Send money"
      description="Transfers execute immediately and are recorded in the double-entry ledger."
      footer={
        result ? (
          <>
            <Button variant="outline" onClick={() => setResult(null)}>
              Send another
            </Button>
            <Button onClick={() => onOpenChange(false)}>Done</Button>
          </>
        ) : (
          <>
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button form="transfer-form" type="submit" loading={mutation.isPending}>
              Send {form.watch('amount') ? formatMoney(Number(form.watch('amount')) * 100) : ''}
            </Button>
          </>
        )
      }
    >
      {result ? (
        <div className="space-y-4">
          <Alert tone={result.status === 'SUCCESS' ? 'success' : 'danger'} title={result.status === 'SUCCESS' ? 'Payment successful' : 'Payment failed'}>
            {result.status === 'SUCCESS'
              ? `${formatMoney(result.amount)} was sent. Reference ${result.reference}.`
              : result.failureReason ?? 'The payment could not be completed.'}
          </Alert>
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm">
            <div className="flex justify-between py-1">
              <span className="text-slate-500">Amount</span>
              <span className="font-semibold">{formatMoney(result.amount)}</span>
            </div>
            <div className="flex justify-between py-1">
              <span className="text-slate-500">Fee</span>
              <span className="font-semibold">{formatMoney(result.fee)}</span>
            </div>
            <div className="flex justify-between border-t border-slate-200 pt-2">
              <span className="text-slate-500">Total</span>
              <span className="font-bold">{formatMoney(result.total)}</span>
            </div>
          </div>
        </div>
      ) : (
        <form id="transfer-form" className="space-y-4" onSubmit={form.handleSubmit((values) => mutation.mutate(values))}>
          {!isLoading && beneficiaries?.length === 0 ? (
            <Alert tone="warning" title="No verified beneficiaries">
              Add and verify a beneficiary before sending money.
            </Alert>
          ) : null}
          <Field label="Beneficiary" error={form.formState.errors.beneficiaryId?.message}>
            <Select {...form.register('beneficiaryId')} disabled={isLoading || !beneficiaries?.length}>
              <option value="">Select a beneficiary</option>
              {beneficiaries?.map((beneficiary) => (
                <option key={beneficiary.id} value={beneficiary.id}>
                  {beneficiary.name} · {beneficiary.bankName ?? (beneficiary.accountNumber ? 'Bank' : 'Wallet')}
                </option>
              ))}
            </Select>
          </Field>
          {selected ? (
            <div className="rounded-xl border border-brand-100 bg-brand-50/60 p-3.5 text-sm">
              <p className="font-semibold text-brand-800">{selected.name}</p>
              <p className="mt-0.5 text-xs text-brand-700">
                {selected.walletUserId ? 'Platform wallet · instant internal transfer' : `${selected.bankName ?? 'Bank'} · ${selected.accountNumber ?? ''}`}
              </p>
            </div>
          ) : null}
          <Field label="Amount (NGN)" error={form.formState.errors.amount?.message} hint="Amounts are stored in kobo minor units.">
            <Input inputMode="decimal" placeholder="25,000.00" {...form.register('amount')} />
          </Field>
          <Field label="Description" error={form.formState.errors.description?.message}>
            <Textarea placeholder="What is this payment for?" rows={2} {...form.register('description')} />
          </Field>
          <Field label="Transaction PIN" error={form.formState.errors.pin?.message} hint="Demo PIN: 1234">
            <Input type="password" inputMode="numeric" maxLength={6} placeholder="••••" {...form.register('pin')} />
          </Field>
          <div className="flex items-start gap-2 rounded-xl bg-slate-50 p-3 text-xs text-slate-500">
            <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            PINs are verified server-side and never stored in this browser. Recipient details are checked before any ledger entry is posted.
          </div>
        </form>
      )}
    </Dialog>
  );
}

export function RetryTransferDialog({
  paymentId,
  open,
  onOpenChange,
  onSuccess,
}: {
  paymentId: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSuccess?: (payment: Payment) => void;
}) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const [pin, setPin] = React.useState('');

  React.useEffect(() => {
    if (open) setPin('');
  }, [open]);

  const mutation = useMutation({
    mutationFn: async () => (await api.post<Payment>(`/transfers/${paymentId}/retry`, { pin })).data,
    onSuccess: (payment) => {
      if (payment.status === 'SUCCESS') toast.success('Retry succeeded', `${payment.reference} completed.`);
      else toast.error('Retry failed', payment.failureReason ?? 'The payment is still failing.');
      void queryClient.invalidateQueries({ queryKey: ['transfers'] });
      void queryClient.invalidateQueries({ queryKey: ['transactions'] });
      void queryClient.invalidateQueries({ queryKey: ['transaction', paymentId] });
      void queryClient.invalidateQueries({ queryKey: ['wallet'] });
      onSuccess?.(payment);
      onOpenChange(false);
    },
    onError: (error) => toast.error('Retry failed', errorMessage(error)),
  });

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Retry payment"
      description="Enter your transaction PIN to retry this payment."
      size="sm"
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={() => mutation.mutate()} loading={mutation.isPending} disabled={pin.length < 4}>
            Retry payment
          </Button>
        </>
      }
    >
      <Field label="Transaction PIN" hint="Demo PIN: 1234">
        <Input
          type="password"
          inputMode="numeric"
          maxLength={6}
          placeholder="••••"
          value={pin}
          onChange={(event) => setPin(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && pin.length >= 4) mutation.mutate();
          }}
        />
      </Field>
    </Dialog>
  );
}

const fundSchema = z.object({
  amount: z.string().min(1, 'Enter an amount').refine((value) => Number(value) > 0, 'Amount must be positive'),
  method: z.enum(['MOCK', 'BANK_TRANSFER', 'CARD']),
});

type FundValues = z.infer<typeof fundSchema>;

export function FundWalletDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const form = useForm<FundValues>({ resolver: zodResolver(fundSchema), defaultValues: { amount: '', method: 'MOCK' } });

  React.useEffect(() => {
    if (open) form.reset({ amount: '', method: 'MOCK' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const mutation = useMutation({
    mutationFn: async (values: FundValues) => {
      const { data } = await api.post<{ payment: Payment; wallet: { available: string } }>('/wallet/fund', values);
      return data;
    },
    onSuccess: (data) => {
      toast.success('Wallet funded', `${formatMoney(data.payment.amount)} added to your available balance.`);
      void queryClient.invalidateQueries({ queryKey: ['wallet'] });
      void queryClient.invalidateQueries({ queryKey: ['transactions'] });
      form.reset();
      onOpenChange(false);
    },
    onError: (error) => toast.error('Funding failed', errorMessage(error)),
  });

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Fund your wallet"
      description="Simulated funding clears instantly. No real money is moved."
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button form="fund-form" type="submit" loading={mutation.isPending}>
            <Wallet className="h-4 w-4" /> Add funds
          </Button>
        </>
      }
    >
      <form id="fund-form" className="space-y-4" onSubmit={form.handleSubmit((values) => mutation.mutate(values))}>
        <Field label="Amount (NGN)" error={form.formState.errors.amount?.message}>
          <Input inputMode="decimal" placeholder="100,000.00" {...form.register('amount')} />
        </Field>
        <Field label="Funding method" error={form.formState.errors.method?.message}>
          <Select {...form.register('method')}>
            <option value="MOCK">Mock instant funding</option>
            <option value="BANK_TRANSFER">Bank transfer (simulated)</option>
            <option value="CARD">Card (simulated)</option>
          </Select>
        </Field>
        <div className="flex items-start gap-2 rounded-xl bg-amber-50 p-3 text-xs text-amber-800">
          <Landmark className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          Provider adapters run in test mode. If credentials are absent, the mock adapter confirms the transaction immediately.
        </div>
      </form>
    </Dialog>
  );
}
