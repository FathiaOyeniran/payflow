import * as React from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Building2,
  CheckCircle2,
  ClipboardCheck,
  Download,
  Eye,
  FileSpreadsheet,
  Plus,
  ShieldAlert,
  Upload,
  XCircle,
} from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { api, errorMessage } from '@/lib/api';
import type { BulkBatch } from '@/lib/types';
import { formatDate, formatDateTime, formatMoney, titleCase } from '@/lib/format';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Dialog,
  EmptyState,
  ErrorState,
  Field,
  Input,
  PageHeader,
  PaginationControls,
  StatusBadge,
  TableSkeleton,
  Textarea,
} from '@/components/ui';
import { useToast } from '@/components/toast';

const uploadSchema = z.object({
  name: z.string().min(2, 'Name the batch'),
  csv: z.string().min(10, 'Paste a CSV payload with a header row'),
});

type UploadValues = z.infer<typeof uploadSchema>;

const SAMPLE_CSV = `name,email,accountNumber,bankCode,amount
Chidi Balogun,payee@demo.spp.local,,,320000
Tunde Adeyemi,,0555666777,058,120000
External Contractor,,0777888999,033,100000`;

function CreateBatchDialog({ open, onOpenChange, onCreated }: { open: boolean; onOpenChange: (open: boolean) => void; onCreated: (batch: BulkBatch) => void }) {
  const { user } = useAuth();
  const toast = useToast();
  const queryClient = useQueryClient();

  const form = useForm<UploadValues>({
    resolver: zodResolver(uploadSchema),
    defaultValues: { name: '', csv: SAMPLE_CSV },
  });

  React.useEffect(() => {
    if (open) form.reset({ name: '', csv: SAMPLE_CSV });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const mutation = useMutation({
    mutationFn: async (values: UploadValues) => {
      if (!user?.business?.id) throw new Error('A business membership is required to create batches.');
      const { data } = await api.post<BulkBatch>('/bulk-payments/import', {
        name: values.name,
        businessId: user.business.id,
        csv: values.csv,
      });
      return data;
    },
    onSuccess: (batch) => {
      const invalid = batch.items?.filter((item) => item.status === 'INVALID').length ?? 0;
      if (invalid) toast.info('Batch imported with warnings', `${invalid} row(s) need correction before submission.`);
      else toast.success('Batch imported', `${batch.itemCount} rows worth ${formatMoney(batch.totalAmount)} are ready for review.`);
      void queryClient.invalidateQueries({ queryKey: ['bulk'] });
      onCreated(batch);
      onOpenChange(false);
    },
    onError: (error) => toast.error('Could not import batch', errorMessage(error)),
  });

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title="Import bulk payment batch"
      description="Upload payroll or supplier rows as CSV. Amounts are entered in NGN and converted to kobo."
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button form="bulk-form" type="submit" loading={mutation.isPending}>
            <Upload className="h-4 w-4" /> Import batch
          </Button>
        </>
      }
    >
      <form id="bulk-form" className="space-y-4" onSubmit={form.handleSubmit((values) => mutation.mutate(values))}>
        <Field label="Batch name" error={form.formState.errors.name?.message}>
          <Input placeholder="December payroll" {...form.register('name')} />
        </Field>
        <Field
          label="CSV rows"
          error={form.formState.errors.csv?.message}
          hint="Required columns: name, amount. Provide either email or accountNumber + bankCode."
        >
          <div className="mb-2 flex items-center gap-2">
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50">
              <Upload className="h-3.5 w-3.5" />
              Choose CSV file
              <input
                type="file"
                accept=".csv,text/csv"
                className="hidden"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  const text = await file.text();
                  form.setValue('csv', text, { shouldValidate: true });
                  if (!form.getValues('name')) {
                    form.setValue('name', file.name.replace(/\.csv$/i, ''), { shouldValidate: true });
                  }
                  e.target.value = '';
                }}
              />
            </label>
            <span className="text-xs text-slate-400">or paste CSV below</span>
          </div>
          <Textarea className="min-h-[180px] font-mono text-xs" {...form.register('csv')} />
        </Field>
        <div className="flex items-start gap-2 rounded-xl bg-slate-50 p-3 text-xs text-slate-500">
          <FileSpreadsheet className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
          Up to 1,000 rows. Invalid rows are still recorded with validation errors so the batch can be corrected instead of
          silently dropping payments.
        </div>
      </form>
    </Dialog>
  );
}

function BatchDetailDialog({ batchId, open, onOpenChange }: { batchId: string | null; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { user } = useAuth();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [decision, setDecision] = React.useState<'approve' | 'reject' | null>(null);
  const [note, setNote] = React.useState('');

  const query = useQuery({
    queryKey: ['bulk', batchId],
    queryFn: async () => (await api.get<BulkBatch>(`/bulk-payments/${batchId}`)).data,
    enabled: open && Boolean(batchId),
  });

  const action = useMutation({
    mutationFn: async ({ kind, note }: { kind: 'submit' | 'approve' | 'reject'; note?: string }) => {
      if (!batchId) throw new Error('No batch selected');
      if (kind === 'submit') return (await api.post(`/bulk-payments/${batchId}/submit`)).data;
      return (await api.post(`/bulk-payments/${batchId}/${kind}`, { note })).data;
    },
    onSuccess: (_, variables) => {
      toast.success(
        variables.kind === 'submit' ? 'Batch submitted' : variables.kind === 'approve' ? 'Batch approved and processed' : 'Batch rejected',
      );
      setDecision(null);
      setNote('');
      void queryClient.invalidateQueries({ queryKey: ['bulk'] });
      void queryClient.invalidateQueries({ queryKey: ['transactions'] });
      void queryClient.invalidateQueries({ queryKey: ['wallet'] });
    },
    onError: (error) => toast.error('Action failed', errorMessage(error)),
  });

  const batch = query.data;
  const invalid = batch?.items?.filter((item) => item.status === 'INVALID').length ?? 0;
  const canSubmit = batch?.status === 'DRAFT' && batch.creatorId === user?.id;

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={onOpenChange}
        size="xl"
        title={batch?.name ?? 'Batch detail'}
        description={batch ? `${batch.itemCount} rows · ${formatMoney(batch.totalAmount)} total` : 'Loading batch…'}
        footer={
          batch ? (
            <>
              {canSubmit ? (
                <Button variant="outline" onClick={() => action.mutate({ kind: 'submit' })} loading={action.isPending}>
                  <ClipboardCheck className="h-4 w-4" /> Submit for approval
                </Button>
              ) : null}
              {batch.status === 'PENDING_APPROVAL' ? (
                <>
                  <Button variant="outline" onClick={() => setDecision('reject')}>
                    <XCircle className="h-4 w-4" /> Reject
                  </Button>
                  <Button onClick={() => setDecision('approve')}>
                    <CheckCircle2 className="h-4 w-4" /> Approve & process
                  </Button>
                </>
              ) : null}
              <Button variant="outline" onClick={() => onOpenChange(false)}>
                Close
              </Button>
            </>
          ) : null
        }
      >
        {query.isLoading ? (
          <TableSkeleton rows={5} cols={4} />
        ) : query.isError ? (
          <ErrorState message="Batch could not be loaded." onRetry={() => query.refetch()} />
        ) : batch ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge status={batch.status} />
              <Badge tone="neutral">{formatDate(batch.createdAt)}</Badge>
              {invalid ? <Badge tone="danger">{invalid} invalid rows</Badge> : null}
            </div>

            {invalid ? (
              <Alert tone="warning" title="Fix invalid rows before submission">
                Correct or remove rows with validation errors. The backend blocks submission while any rows are invalid.
              </Alert>
            ) : null}

            {batch.status === 'PENDING_APPROVAL' && batch.creatorId === user?.id ? (
              <Alert tone="info" title="Maker-checker is active">
                You created this batch, so a different approver must approve it unless an admin enables self-approval in the
                Time Travel console.
              </Alert>
            ) : null}

            <div className="table-wrap rounded-xl border border-slate-200">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Row</th>
                    <th>Recipient</th>
                    <th>Destination</th>
                    <th>Status</th>
                    <th className="text-right">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {batch.items?.map((item) => (
                    <tr key={item.id}>
                      <td className="text-xs text-slate-400">{item.rowNumber}</td>
                      <td>
                        <p className="font-medium text-slate-800">{item.recipientName}</p>
                        {item.validationError ? <p className="mt-0.5 text-[11px] text-rose-600">{item.validationError}</p> : null}
                      </td>
                      <td className="text-xs text-slate-500">
                        {item.accountNumber ? `${item.accountNumber} · ${item.bankCode ?? 'bank'}` : 'Platform wallet'}
                      </td>
                      <td><StatusBadge status={item.status} /></td>
                      <td className="text-right font-semibold">{formatMoney(item.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {batch.approvals?.length ? (
              <div>
                <p className="mb-2 text-sm font-semibold text-slate-800">Approval trail</p>
                <div className="space-y-2">
                  {batch.approvals.map((approval) => (
                    <div key={approval.id} className="flex items-center justify-between rounded-xl border border-slate-100 px-3 py-2 text-sm">
                      <div>
                        <p className="font-medium text-slate-700">{titleCase(approval.decision)}</p>
                        {approval.note ? <p className="text-xs text-slate-500">{approval.note}</p> : null}
                      </div>
                      <span className="text-xs text-slate-400">{formatDateTime(approval.createdAt)}</span>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </Dialog>

      <Dialog
        open={Boolean(decision)}
        onOpenChange={(next) => !next && setDecision(null)}
        title={decision === 'approve' ? 'Approve and process batch?' : 'Reject this batch?'}
        description={
          decision === 'approve'
            ? 'Approval triggers immediate payment execution for every pending row. This posts real ledger entries in the simulation.'
            : 'Rejection stops the batch. You must provide a reason for the audit trail.'
        }
        footer={
          <>
            <Button variant="outline" onClick={() => setDecision(null)}>
              Cancel
            </Button>
            <Button
              variant={decision === 'approve' ? 'primary' : 'danger'}
              loading={action.isPending}
              disabled={decision === 'reject' && note.trim().length < 2}
              onClick={() => decision && action.mutate({ kind: decision, note: note || undefined })}
            >
              {decision === 'approve' ? 'Approve batch' : 'Reject batch'}
            </Button>
          </>
        }
      >
        <Field label={decision === 'approve' ? 'Note (optional)' : 'Rejection reason'} hint={decision === 'approve' ? 'Stored in the approval trail.' : 'At least 2 characters.'}>
          <Textarea value={note} onChange={(event) => setNote(event.target.value)} placeholder={decision === 'approve' ? 'Approved for December payroll' : 'Explain what needs to change'} />
        </Field>
        {decision === 'approve' ? (
          <div className="mt-3 flex items-start gap-2 rounded-xl bg-amber-50 p-3 text-xs text-amber-800">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
            Each item is executed with a deterministic idempotency key, so re-approval cannot double-pay.
          </div>
        ) : null}
      </Dialog>
    </>
  );
}

export function BulkPage() {
  const { user } = useAuth();
  const [page, setPage] = React.useState(1);
  const [createOpen, setCreateOpen] = React.useState(false);
  const [selected, setSelected] = React.useState<string | null>(null);

  // The API requires business membership (admins exempt); don't fire a
  // request we know will 403 for restricted users.
  const canViewBatches = Boolean(user?.business) || user?.role === 'ADMIN';

  const query = useQuery({
    queryKey: ['bulk', 'list', page],
    enabled: canViewBatches,
    queryFn: async () => {
      const response = await api.get<BulkBatch[]>(`/bulk-payments?page=${page}&pageSize=10`);
      return { items: response.data, meta: response.meta };
    },
  });

  const batches = query.data?.items ?? [];
  const pending = batches.filter((batch) => batch.status === 'PENDING_APPROVAL').length;
  const totalValue = batches.reduce((sum, batch) => sum + Number(batch.totalAmount), 0);

  const downloadSample = () => {
    const blob = new Blob([SAMPLE_CSV], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'bulk-payments-sample.csv';
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div>
      <PageHeader
        title="Bulk payments & approvals"
        description="Import payroll or supplier batches, enforce maker-checker approval, then process every row through the same ledger."
        actions={
          <>
            <Button variant="outline" onClick={downloadSample}>
              <Download className="h-4 w-4" /> Sample CSV
            </Button>
            <Button onClick={() => setCreateOpen(true)} disabled={!user?.business}>
              <Plus className="h-4 w-4" /> Import batch
            </Button>
          </>
        }
      />

      {!canViewBatches ? (
        <Alert tone="info" title="Business membership required" className="mb-5">
          You are signed in without a business workspace. Use <span className="font-semibold">business@demo.spp.local</span> to
          create batches or <span className="font-semibold">approver@demo.spp.local</span> to review them. Admins can view all
          batches.
        </Alert>
      ) : user?.business ? (
        <div className="mb-5 flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm">
          <Building2 className="h-4 w-4 text-brand-600" />
          <span className="font-semibold text-slate-800">{user.business.name}</span>
          <Badge tone="brand">{titleCase(user.business.role)}</Badge>
          <span className="text-xs text-slate-400">Maker-checker workspace</span>
        </div>
      ) : null}

      {canViewBatches ? (
      <div className="mb-5 grid gap-4 sm:grid-cols-3">
        <Card className="p-4">
          <p className="text-xs font-medium text-slate-500">Batches</p>
          <p className="mt-1 text-xl font-bold text-slate-900">{batches.length}</p>
        </Card>
        <Card className="p-4">
          <p className="text-xs font-medium text-slate-500">Awaiting approval</p>
          <p className="mt-1 text-xl font-bold text-amber-600">{pending}</p>
        </Card>
        <Card className="p-4">
          <p className="text-xs font-medium text-slate-500">Value on this page</p>
          <p className="mt-1 text-xl font-bold text-slate-900">{formatMoney(totalValue)}</p>
        </Card>
      </div>
      ) : null}

      <Card>
        <CardHeader>
          <div>
            <CardTitle>Batch queue</CardTitle>
            <p className="mt-0.5 text-sm text-slate-500">Draft → pending approval → approved & processed.</p>
          </div>
        </CardHeader>
        <CardContent className="pt-0">
          {!canViewBatches ? (
            <EmptyState
              title="Bulk payments need a business workspace"
              description="Sign in with a business or approver account to create and review payroll batches."
              icon={Building2}
            />
          ) : query.isLoading ? (
            <TableSkeleton rows={5} cols={5} />
          ) : query.isError ? (
            <ErrorState message="Batches could not be loaded. Please try again." onRetry={() => query.refetch()} />
          ) : batches.length === 0 ? (
            <EmptyState
              title="No batches yet"
              description="Import a payroll CSV to start a maker-checker approval flow."
              icon={FileSpreadsheet}
              action={user?.business ? <Button size="sm" onClick={() => setCreateOpen(true)}>Import batch</Button> : undefined}
            />
          ) : (
            <>
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Batch</th>
                      <th>Items</th>
                      <th>Status</th>
                      <th>Submitted</th>
                      <th className="text-right">Total</th>
                      <th className="text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {batches.map((batch) => (
                      <tr key={batch.id}>
                        <td>
                          <p className="font-semibold text-slate-800">{batch.name}</p>
                          <p className="text-xs text-slate-400">{formatDate(batch.createdAt)}</p>
                        </td>
                        <td className="text-sm text-slate-600">{batch.itemCount}</td>
                        <td><StatusBadge status={batch.status} /></td>
                        <td className="whitespace-nowrap text-xs text-slate-500">{batch.submittedAt ? formatDateTime(batch.submittedAt) : '—'}</td>
                        <td className="text-right font-semibold text-slate-900">{formatMoney(batch.totalAmount)}</td>
                        <td className="text-right">
                          <Button variant="ghost" size="sm" onClick={() => setSelected(batch.id)}>
                            <Eye className="h-4 w-4" /> Review
                          </Button>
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
                label="batches"
              />
            </>
          )}
        </CardContent>
      </Card>

      <CreateBatchDialog open={createOpen} onOpenChange={setCreateOpen} onCreated={(batch) => setSelected(batch.id)} />
      <BatchDetailDialog batchId={selected} open={Boolean(selected)} onOpenChange={(open) => !open && setSelected(null)} />
    </div>
  );
}
