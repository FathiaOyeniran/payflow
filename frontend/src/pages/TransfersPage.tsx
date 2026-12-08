import * as React from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeftRight, ExternalLink, RotateCcw, Send } from 'lucide-react';
import { api, errorMessage } from '@/lib/api';
import type { Payment } from '@/lib/types';
import { formatDateTime, formatMoney, titleCase } from '@/lib/format';
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  EmptyState,
  ErrorState,
  PageHeader,
  PaginationControls,
  StatusBadge,
  TableSkeleton,
} from '@/components/ui';
import { useToast } from '@/components/toast';
import { TransferDialog } from '@/components/payment-dialogs';

export function TransfersPage() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const [page, setPage] = React.useState(1);
  const [sendOpen, setSendOpen] = React.useState(false);

  const query = useQuery({
    queryKey: ['transfers', page],
    queryFn: async () => {
      const response = await api.get<Payment[]>(`/transfers?page=${page}&pageSize=10`);
      return { items: response.data, meta: response.meta };
    },
  });

  const retry = useMutation({
    mutationFn: async (id: string) => (await api.post<Payment>(`/transfers/${id}/retry`)).data,
    onSuccess: (payment) => {
      if (payment.status === 'SUCCESS') toast.success('Retry succeeded', `${payment.reference} completed.`);
      else toast.error('Retry failed', payment.failureReason ?? 'The payment is still failing.');
      void queryClient.invalidateQueries({ queryKey: ['transfers'] });
      void queryClient.invalidateQueries({ queryKey: ['transactions'] });
      void queryClient.invalidateQueries({ queryKey: ['wallet'] });
    },
    onError: (error) => toast.error('Retry failed', errorMessage(error)),
  });

  const items = query.data?.items ?? [];
  const sent = items.filter((item) => item.status === 'SUCCESS').reduce((sum, item) => sum + Number(item.amount), 0);

  return (
    <div>
      <PageHeader
        title="Transfers"
        description="Immediate wallet and bank transfers. Failed payments can be retried without duplicating ledger entries."
        actions={
          <Button onClick={() => setSendOpen(true)}>
            <Send className="h-4 w-4" /> Send money
          </Button>
        }
      />

      <div className="mb-5 grid gap-4 sm:grid-cols-3">
        <Card className="p-4">
          <p className="text-xs font-medium text-slate-500">Transfers on this page</p>
          <p className="mt-1 text-xl font-bold text-slate-900">{items.length}</p>
        </Card>
        <Card className="p-4">
          <p className="text-xs font-medium text-slate-500">Successfully sent</p>
          <p className="mt-1 text-xl font-bold text-slate-900">{formatMoney(sent)}</p>
        </Card>
        <Card className="p-4">
          <p className="text-xs font-medium text-slate-500">Needs attention</p>
          <p className="mt-1 text-xl font-bold text-slate-900">{items.filter((item) => item.status.includes('FAILED')).length}</p>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <div>
            <CardTitle>Transfer history</CardTitle>
            <CardDescription>Wallet transfers clear instantly; bank transfers run through the mock/test provider.</CardDescription>
          </div>
          <Link to="/transactions" className="text-xs font-semibold text-brand-600 hover:text-brand-700">
            Full transaction ledger
          </Link>
        </CardHeader>
        <CardContent className="pt-0">
          {query.isLoading ? (
            <TableSkeleton rows={6} cols={5} />
          ) : query.isError ? (
            <ErrorState message="Transfers could not be loaded." onRetry={() => query.refetch()} />
          ) : items.length === 0 ? (
            <EmptyState
              title="No transfers yet"
              description="Send your first payment to a verified beneficiary."
              icon={ArrowLeftRight}
              action={<Button size="sm" onClick={() => setSendOpen(true)}>Send money</Button>}
            />
          ) : (
            <>
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Reference</th>
                      <th>Recipient / description</th>
                      <th>Channel</th>
                      <th>Status</th>
                      <th>Date</th>
                      <th className="text-right">Amount</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((payment) => (
                      <tr key={payment.id}>
                        <td>
                          <Link to={`/transactions/${payment.id}`} className="font-mono text-xs font-medium text-slate-700 hover:text-brand-600">
                            {payment.reference}
                          </Link>
                        </td>
                        <td>
                          <p className="font-medium text-slate-800">{payment.description ?? 'Transfer'}</p>
                          <p className="text-xs text-slate-400">{payment.beneficiary?.name ?? titleCase(payment.type)}</p>
                        </td>
                        <td className="text-xs text-slate-500">{titleCase(payment.channel)}</td>
                        <td>
                          <StatusBadge status={payment.status} />
                          {payment.failureReason ? <p className="mt-1 max-w-[200px] text-[11px] text-rose-600">{payment.failureReason}</p> : null}
                        </td>
                        <td className="whitespace-nowrap text-xs text-slate-500">{formatDateTime(payment.createdAt)}</td>
                        <td className="text-right font-semibold text-slate-900">{formatMoney(payment.amount)}</td>
                        <td>
                          <div className="flex items-center justify-end gap-1">
                            {payment.status.includes('FAILED') ? (
                              <Button variant="ghost" size="icon" title="Retry payment" onClick={() => retry.mutate(payment.id)} disabled={retry.isPending}>
                                <RotateCcw className="h-4 w-4" />
                              </Button>
                            ) : null}
                            <Link to={`/transactions/${payment.id}`}>
                              <Button variant="ghost" size="icon" title="Open details">
                                <ExternalLink className="h-4 w-4" />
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
                label="transfers"
              />
            </>
          )}
        </CardContent>
      </Card>

      <TransferDialog open={sendOpen} onOpenChange={setSendOpen} />
    </div>
  );
}
