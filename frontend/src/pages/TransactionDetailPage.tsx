import * as React from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  ArrowLeftRight,
  CheckCircle2,
  Download,
  Landmark,
  ReceiptText,
  RotateCcw,
  Scale,
  ShieldCheck,
  UserRound,
} from 'lucide-react';
import { api, download, errorMessage } from '@/lib/api';
import type { Payment } from '@/lib/types';
import { formatDate, formatDateTime, formatMoney, titleCase } from '@/lib/format';
import {
  Alert,
  Badge,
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
import { useToast } from '@/components/toast';

function InfoRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 border-b border-slate-100 py-2.5 last:border-0">
      <span className="text-sm text-slate-500">{label}</span>
      <span className="text-right text-sm font-medium text-slate-800">{value}</span>
    </div>
  );
}

export function TransactionDetailPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const toast = useToast();
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: ['transaction', id],
    queryFn: async () => (await api.get<Payment>(`/transactions/${id}`)).data,
    enabled: Boolean(id),
  });

  const retry = useMutation({
    mutationFn: async () => (await api.post<Payment>(`/transfers/${id}/retry`)).data,
    onSuccess: (payment) => {
      if (payment.status === 'SUCCESS') toast.success('Retry succeeded', `${payment.reference} completed.`);
      else toast.error('Retry failed', payment.failureReason ?? 'The payment still fails.');
      void queryClient.invalidateQueries({ queryKey: ['transaction', id] });
      void queryClient.invalidateQueries({ queryKey: ['transactions'] });
      void queryClient.invalidateQueries({ queryKey: ['wallet'] });
    },
    onError: (error) => toast.error('Retry failed', errorMessage(error)),
  });

  const downloadReceipt = async () => {
    if (!query.data) return;
    try {
      await download(`/transactions/${id}/receipt`, `receipt-${query.data.reference}.pdf`);
    } catch (error) {
      toast.error('Receipt failed', errorMessage(error));
    }
  };

  if (query.isLoading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-36" />
        <Skeleton className="h-64" />
      </div>
    );
  }

  if (query.isError || !query.data) return <ErrorState message="Transaction not found or you do not have access." onRetry={() => query.refetch()} />;

  const payment = query.data;
  const ledger = payment.ledgerTransactions ?? [];
  const provider = payment.providerTransactions ?? [];
  const entries = ledger.flatMap((transaction) => transaction.entries);
  const debits = entries.filter((entry) => entry.direction === 'DEBIT').reduce((sum, entry) => sum + BigInt(entry.amount), 0n);
  const credits = entries.filter((entry) => entry.direction === 'CREDIT').reduce((sum, entry) => sum + BigInt(entry.amount), 0n);
  const balanced = debits === credits && entries.length > 0;
  const incoming = payment.type === 'FUNDING' || payment.direction === 'CREDIT';

  return (
    <div>
      <button className="mb-3 inline-flex items-center gap-1.5 text-sm font-medium text-slate-500 hover:text-slate-800" onClick={() => navigate('/transactions')}>
        <ArrowLeft className="h-4 w-4" /> Back to transactions
      </button>

      <PageHeader
        title={payment.description ?? titleCase(payment.type)}
        description={`Reference ${payment.reference}`}
        actions={
          <>
            {payment.status.includes('FAILED') ? (
              <Button variant="outline" onClick={() => retry.mutate()} loading={retry.isPending}>
                <RotateCcw className="h-4 w-4" /> Retry payment
              </Button>
            ) : null}
            <Button variant="outline" onClick={downloadReceipt}>
              <Download className="h-4 w-4" /> PDF receipt
            </Button>
          </>
        }
      />

      <div className="grid gap-5 xl:grid-cols-[1.4fr_1fr]">
        <div className="space-y-5">
          <Card className="overflow-hidden">
            <div className={`px-6 py-7 text-white ${incoming ? 'bg-gradient-to-br from-emerald-600 to-teal-700' : 'bg-gradient-to-br from-brand-700 to-indigo-800'}`}>
              <div className="flex items-start justify-between">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wider text-white/70">
                    {incoming ? 'Money received' : 'Amount sent'}
                  </p>
                  <p className="mt-1 text-3xl font-bold tracking-tight">
                    {incoming ? '+' : '−'}{formatMoney(payment.amount)}
                  </p>
                  <p className="mt-1 text-sm text-white/75">Total including fee {formatMoney(payment.total)}</p>
                </div>
                <StatusBadge status={payment.status} className="bg-white/15 text-white" />
              </div>
              <div className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-white/70">
                <span className="inline-flex items-center gap-1.5">
                  {payment.channel === 'INTERNAL' ? <ArrowLeftRight className="h-3.5 w-3.5" /> : <Landmark className="h-3.5 w-3.5" />}
                  {titleCase(payment.channel)}
                </span>
                <span>{formatDateTime(payment.createdAt)}</span>
                <span>Fee {formatMoney(payment.fee)}</span>
              </div>
            </div>
            {payment.failureReason ? (
              <div className="border-b border-rose-100 bg-rose-50 px-6 py-3 text-sm text-rose-700">{payment.failureReason}</div>
            ) : null}
            <CardContent className="py-5">
              <div className="grid gap-x-8 sm:grid-cols-2">
                <div>
                  <InfoRow label="Type" value={titleCase(payment.type)} />
                  <InfoRow label="Category" value={titleCase(payment.category)} />
                  <InfoRow label="Direction" value={titleCase(payment.direction)} />
                  <InfoRow label="Currency" value={payment.currency} />
                </div>
                <div>
                  <InfoRow label="Created" value={formatDate(payment.createdAt)} />
                  <InfoRow label="Completed" value={payment.completedAt ? formatDate(payment.completedAt) : '—'} />
                  <InfoRow label="Retries" value={`${payment.retryCount}`} />
                  <InfoRow label="Provider reference" value={payment.providerReference ?? '—'} />
                </div>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <div>
                <CardTitle>Double-entry ledger</CardTitle>
                <p className="mt-0.5 text-sm text-slate-500">Each movement posts balanced debits and credits under an idempotent reference.</p>
              </div>
              <Badge tone={balanced ? 'success' : 'danger'}>
                <Scale className="h-3 w-3" /> {balanced ? 'Balanced' : entries.length ? 'Unbalanced' : 'No entries'}
              </Badge>
            </CardHeader>
            <CardContent className="pt-0">
              {entries.length === 0 ? (
                <p className="rounded-xl bg-slate-50 p-4 text-sm text-slate-500">
                  No ledger entries were posted. This usually means the payment failed before settlement.
                </p>
              ) : (
                <>
                  <div className="table-wrap">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Ledger transaction</th>
                          <th>Account</th>
                          <th>Direction</th>
                          <th className="text-right">Amount</th>
                        </tr>
                      </thead>
                      <tbody>
                        {ledger.map((transaction) =>
                          transaction.entries.map((entry) => (
                            <tr key={entry.id}>
                              <td>
                                <p className="font-mono text-[11px] text-slate-600">{transaction.reference}</p>
                                <p className="text-xs text-slate-400">{titleCase(transaction.type)}</p>
                              </td>
                              <td className="font-mono text-xs text-slate-600">{entry.account.code}</td>
                              <td>
                                <Badge tone={entry.direction === 'DEBIT' ? 'warning' : 'success'}>{entry.direction}</Badge>
                              </td>
                              <td className="text-right font-semibold">{formatMoney(entry.amount)}</td>
                            </tr>
                          )),
                        )}
                      </tbody>
                    </table>
                  </div>
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 px-4 py-3 text-sm">
                    <span className="text-slate-500">Debits {formatMoney(debits)} · Credits {formatMoney(credits)}</span>
                    <span className={`inline-flex items-center gap-1.5 font-semibold ${balanced ? 'text-emerald-600' : 'text-rose-600'}`}>
                      <CheckCircle2 className="h-4 w-4" /> {balanced ? 'Zero-sum verified' : 'Mismatch detected'}
                    </span>
                  </div>
                </>
              )}
            </CardContent>
          </Card>
        </div>

        <div className="space-y-5">
          <Card>
            <CardHeader>
              <CardTitle>Parties</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 pt-0">
              <div className="flex items-center gap-3 rounded-xl border border-slate-100 p-3">
                <div className="flex h-9 w-9 items-center justify-center rounded-full bg-slate-100 text-slate-500">
                  <UserRound className="h-4 w-4" />
                </div>
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Payer</p>
                  <p className="text-sm font-semibold text-slate-800">{payment.payer?.fullName ?? 'You'}</p>
                </div>
              </div>
              <div className="flex items-center gap-3 rounded-xl border border-slate-100 p-3">
                <div className="flex h-9 w-9 items-center justify-center rounded-full bg-brand-50 text-brand-600">
                  <ReceiptText className="h-4 w-4" />
                </div>
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Recipient</p>
                  <p className="text-sm font-semibold text-slate-800">{payment.payee?.fullName ?? payment.beneficiary?.name ?? 'External bank account'}</p>
                </div>
              </div>
            </CardContent>
          </Card>

          {provider.length ? (
            <Card>
              <CardHeader>
                <CardTitle>Provider events</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 pt-0">
                {provider.map((event) => (
                  <div key={event.id} className="rounded-xl border border-slate-100 p-3 text-sm">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-slate-700">{titleCase(event.provider)}</span>
                      <StatusBadge status={event.status} />
                    </div>
                    <p className="mt-1 font-mono text-[11px] text-slate-400">{event.reference}</p>
                    {event.settledAt ? <p className="text-xs text-slate-500">Settled {formatDateTime(event.settledAt)}</p> : null}
                  </div>
                ))}
              </CardContent>
            </Card>
          ) : null}

          <Card>
            <CardContent className="space-y-2 py-5 text-xs text-slate-500">
              <p className="flex items-start gap-2"><ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-500" /> Webhook replays are deduplicated by provider event reference.</p>
              <p className="flex items-start gap-2"><ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-brand-500" /> Retries reuse the original idempotency key and do not double-debit the wallet.</p>
            </CardContent>
          </Card>
        </div>
      </div>

      {!balanced && entries.length > 0 ? (
        <Alert tone="danger" title="Ledger mismatch" className="mt-5">
          This should never happen in normal operation. Administrators can run reconciliation from the admin console to
          investigate and resolve the discrepancy.
        </Alert>
      ) : null}
    </div>
  );
}
