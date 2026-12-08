import * as React from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowDownLeft, ArrowUpRight, Download, ExternalLink, ReceiptText, Search } from 'lucide-react';
import { api, download, errorMessage } from '@/lib/api';
import type { Payment } from '@/lib/types';
import { formatDate, formatDateTime, formatMoney, titleCase } from '@/lib/format';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  EmptyState,
  ErrorState,
  Input,
  PageHeader,
  PaginationControls,
  Select,
  StatusBadge,
  TableSkeleton,
} from '@/components/ui';
import { useToast } from '@/components/toast';

const STATUSES = ['SUCCESS', 'PENDING', 'PROCESSING', 'FAILED', 'PERMANENT_FAILED', 'CANCELLED', 'REFUNDED'];
const TYPES = ['WALLET_TRANSFER', 'BANK_TRANSFER', 'SCHEDULED_PAYMENT', 'FUNDING'];
const CATEGORIES = ['RENT', 'SALARY', 'SCHOOL_FEES', 'BILLS', 'SUPPLIERS', 'FAMILY', 'SUBSCRIPTIONS', 'LOAN', 'OTHER'];

export function TransactionsPage() {
  const toast = useToast();
  const [search, setSearch] = React.useState('');
  const [status, setStatus] = React.useState('');
  const [type, setType] = React.useState('');
  const [category, setCategory] = React.useState('');
  const [dateFrom, setDateFrom] = React.useState('');
  const [dateTo, setDateTo] = React.useState('');
  const [page, setPage] = React.useState(1);

  React.useEffect(() => setPage(1), [search, status, type, category, dateFrom, dateTo]);

  const query = useQuery({
    queryKey: ['transactions', { search, status, type, category, dateFrom, dateTo, page }],
    queryFn: async () => {
      const params = new URLSearchParams({ page: String(page), pageSize: '12' });
      if (search) params.set('search', search);
      if (status) params.set('status', status);
      if (type) params.set('type', type);
      if (category) params.set('category', category);
      if (dateFrom) params.set('dateFrom', dateFrom);
      if (dateTo) params.set('dateTo', dateTo);
      const response = await api.get<Payment[]>(`/transactions?${params.toString()}`);
      return { items: response.data, meta: response.meta };
    },
  });

  const items = query.data?.items ?? [];
  const inflow = items.filter((item) => item.type === 'FUNDING' || item.direction === 'CREDIT').reduce((sum, item) => sum + Number(item.total), 0);
  const outflow = items.reduce((sum, item) => sum + Number(item.total), 0) - inflow;

  const exportCsv = async () => {
    try {
      await download('/transactions/export.csv', 'wallet-statement.csv');
    } catch (error) {
      toast.error('Export failed', errorMessage(error));
    }
  };

  const reset = () => {
    setSearch('');
    setStatus('');
    setType('');
    setCategory('');
    setDateFrom('');
    setDateTo('');
  };

  return (
    <div>
      <PageHeader
        title="Transactions"
        description="Every payment, funding event and scheduled execution with filters, receipts and CSV export."
        actions={
          <Button variant="outline" onClick={exportCsv}>
            <Download className="h-4 w-4" /> Export CSV
          </Button>
        }
      />

      <div className="mb-5 grid gap-4 sm:grid-cols-3">
        <Card className="p-4">
          <p className="text-xs font-medium text-slate-500">On this page</p>
          <p className="mt-1 text-xl font-bold text-slate-900">{items.length}</p>
        </Card>
        <Card className="p-4">
          <p className="text-xs font-medium text-slate-500">Inflow</p>
          <p className="mt-1 text-xl font-bold text-emerald-600">{formatMoney(inflow)}</p>
        </Card>
        <Card className="p-4">
          <p className="text-xs font-medium text-slate-500">Outflow</p>
          <p className="mt-1 text-xl font-bold text-slate-900">{formatMoney(Math.max(0, outflow))}</p>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Ledger activity</CardTitle>
          <Button variant="ghost" size="sm" onClick={reset}>
            Reset filters
          </Button>
        </CardHeader>
        <CardContent className="pt-0">
          <div className="mb-4 grid gap-2 lg:grid-cols-6">
            <div className="relative lg:col-span-2">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <Input className="pl-9" placeholder="Reference or description" value={search} onChange={(event) => setSearch(event.target.value)} />
            </div>
            <Select value={status} onChange={(event) => setStatus(event.target.value)}>
              <option value="">All statuses</option>
              {STATUSES.map((item) => (
                <option key={item} value={item}>{titleCase(item)}</option>
              ))}
            </Select>
            <Select value={type} onChange={(event) => setType(event.target.value)}>
              <option value="">All types</option>
              {TYPES.map((item) => (
                <option key={item} value={item}>{titleCase(item)}</option>
              ))}
            </Select>
            <Select value={category} onChange={(event) => setCategory(event.target.value)}>
              <option value="">All categories</option>
              {CATEGORIES.map((item) => (
                <option key={item} value={item}>{titleCase(item)}</option>
              ))}
            </Select>
            <div className="grid grid-cols-2 gap-2">
              <Input type="date" value={dateFrom} onChange={(event) => setDateFrom(event.target.value)} title="From date" />
              <Input type="date" value={dateTo} onChange={(event) => setDateTo(event.target.value)} title="To date" />
            </div>
          </div>

          {query.isLoading ? (
            <TableSkeleton rows={8} cols={6} />
          ) : query.isError ? (
            <ErrorState message="Transactions could not be loaded." onRetry={() => query.refetch()} />
          ) : items.length === 0 ? (
            <EmptyState title="No matching transactions" description="Adjust your filters or create a new payment." icon={ReceiptText} />
          ) : (
            <>
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Transaction</th>
                      <th>Type</th>
                      <th>Category</th>
                      <th>Status</th>
                      <th>Date</th>
                      <th className="text-right">Amount</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((payment) => {
                      const incoming = payment.type === 'FUNDING' || payment.direction === 'CREDIT';
                      return (
                        <tr key={payment.id}>
                          <td>
                            <div className="flex items-center gap-3">
                              <div className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${incoming ? 'bg-emerald-50 text-emerald-600' : 'bg-slate-100 text-slate-500'}`}>
                                {incoming ? <ArrowDownLeft className="h-4 w-4" /> : <ArrowUpRight className="h-4 w-4" />}
                              </div>
                              <div>
                                <Link to={`/transactions/${payment.id}`} className="font-medium text-slate-800 hover:text-brand-600">
                                  {payment.description ?? titleCase(payment.type)}
                                </Link>
                                <p className="font-mono text-[11px] text-slate-400">{payment.reference}</p>
                              </div>
                            </div>
                          </td>
                          <td className="text-xs text-slate-500">{titleCase(payment.type)}</td>
                          <td className="text-xs text-slate-500">{titleCase(payment.category)}</td>
                          <td><StatusBadge status={payment.status} /></td>
                          <td className="whitespace-nowrap text-xs text-slate-500">{formatDateTime(payment.createdAt)}</td>
                          <td className={`text-right font-semibold ${incoming ? 'text-emerald-600' : 'text-slate-900'}`}>
                            {incoming ? '+' : '−'}{formatMoney(payment.total)}
                          </td>
                          <td>
                            <Link to={`/transactions/${payment.id}`}>
                              <Button variant="ghost" size="icon" title="Open transaction">
                                <ExternalLink className="h-4 w-4" />
                              </Button>
                            </Link>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <PaginationControls
                page={query.data?.meta?.page ?? 1}
                totalPages={query.data?.meta?.totalPages ?? 1}
                total={query.data?.meta?.total ?? 0}
                onPageChange={setPage}
                label="transactions"
              />
            </>
          )}
        </CardContent>
      </Card>

      <p className="mt-4 text-xs text-slate-400">Statement export includes up to 10,000 of your latest transactions. Receipts are available per transaction.</p>
      <div className="mt-1 text-xs text-slate-400">Dates are shown in your local timezone; server execution is simulated in Africa/Lagos by default.</div>
    </div>
  );
}
