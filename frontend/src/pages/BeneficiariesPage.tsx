import * as React from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import {
  BadgeCheck,
  Building2,
  Landmark,
  Mail,
  Pencil,
  Plus,
  Search,
  Send,
  Trash2,
  UserRound,
  Users,
  Wallet,
} from 'lucide-react';
import { api, errorMessage } from '@/lib/api';
import type { Beneficiary } from '@/lib/types';
import { formatDate, titleCase } from '@/lib/format';
import {
  Button,
  Card,
  CardContent,
  Dialog,
  EmptyState,
  ErrorState,
  Field,
  Input,
  Label,
  PageHeader,
  PaginationControls,
  Select,
  StatusBadge,
  Switch,
  TableSkeleton,
} from '@/components/ui';
import { useToast } from '@/components/toast';
import { TransferDialog } from '@/components/payment-dialogs';
import { cn } from '@/lib/utils';

const CATEGORIES = ['RENT', 'SALARY', 'SCHOOL_FEES', 'BILLS', 'SUPPLIERS', 'FAMILY', 'SUBSCRIPTIONS', 'LOAN', 'OTHER'];

const createSchema = z
  .object({
    name: z.string().min(2, 'Enter a recipient name'),
    category: z.string().min(1),
    label: z.string().max(80).optional(),
    mode: z.enum(['WALLET', 'BANK']),
    walletEmail: z.string().optional(),
    accountNumber: z.string().optional(),
    bankCode: z.string().optional(),
    bankName: z.string().optional(),
    autoVerify: z.boolean(),
  })
  .superRefine((data, ctx) => {
    if (data.mode === 'WALLET' && !data.walletEmail) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['walletEmail'], message: 'Enter the wallet email' });
    }
    if (data.mode === 'WALLET' && data.walletEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.walletEmail)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['walletEmail'], message: 'Enter a valid email' });
    }
    if (data.mode === 'BANK' && (!data.accountNumber || data.accountNumber.length < 8)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['accountNumber'], message: 'Enter a valid account number' });
    }
    if (data.mode === 'BANK' && (!data.bankCode || data.bankCode.length < 3)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['bankCode'], message: 'Enter a bank code' });
    }
  });

type CreateValues = z.infer<typeof createSchema>;

const editSchema = z.object({
  name: z.string().min(2),
  category: z.string().min(1),
  label: z.string().max(80).optional(),
  accountNumber: z.string().optional(),
  bankCode: z.string().optional(),
  bankName: z.string().optional(),
  pin: z.string().min(4, 'Enter your PIN'),
});

type EditValues = z.infer<typeof editSchema>;

function BeneficiaryForm({
  open,
  onOpenChange,
  editing,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editing: Beneficiary | null;
}) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const isEdit = Boolean(editing);

  const createForm = useForm<CreateValues>({
    resolver: zodResolver(createSchema),
    defaultValues: {
      name: '',
      category: 'FAMILY',
      label: '',
      mode: 'WALLET',
      walletEmail: '',
      accountNumber: '',
      bankCode: '',
      bankName: '',
      autoVerify: true,
    },
  });

  const editForm = useForm<EditValues>({
    resolver: zodResolver(editSchema),
    defaultValues: { name: '', category: 'FAMILY', label: '', accountNumber: '', bankCode: '', bankName: '', pin: '' },
  });

  React.useEffect(() => {
    if (!open) return;
    if (editing) {
      editForm.reset({
        name: editing.name,
        category: editing.category,
        label: editing.label ?? '',
        accountNumber: editing.accountNumber ?? '',
        bankCode: editing.bankCode ?? '',
        bankName: editing.bankName ?? '',
        pin: '',
      });
    } else {
      createForm.reset({
        name: '',
        category: 'FAMILY',
        label: '',
        mode: 'WALLET',
        walletEmail: '',
        accountNumber: '',
        bankCode: '',
        bankName: '',
        autoVerify: true,
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, editing]);

  const mode = createForm.watch('mode');

  const mutation = useMutation({
    mutationFn: async (values: CreateValues | EditValues) => {
      if (editing) {
        const { pin, ...rest } = values as EditValues;
        const { data } = await api.patch<Beneficiary>(`/beneficiaries/${editing.id}`, {
          ...rest,
          label: rest.label || null,
          accountNumber: rest.accountNumber || undefined,
          bankCode: rest.bankCode || undefined,
          pin,
        });
        return data;
      }
      const createValues = values as CreateValues;
      const { data } = await api.post<Beneficiary>('/beneficiaries', {
        name: createValues.name,
        category: createValues.category,
        label: createValues.label || undefined,
        walletEmail: createValues.mode === 'WALLET' ? createValues.walletEmail : undefined,
        accountNumber: createValues.mode === 'BANK' ? createValues.accountNumber : undefined,
        bankCode: createValues.mode === 'BANK' ? createValues.bankCode : undefined,
        bankName: createValues.mode === 'BANK' ? createValues.bankName : undefined,
        autoVerify: createValues.autoVerify,
      });
      return data;
    },
    onSuccess: (data) => {
      toast.success(isEdit ? 'Beneficiary updated' : 'Beneficiary added', data.name);
      void queryClient.invalidateQueries({ queryKey: ['beneficiaries'] });
      onOpenChange(false);
    },
    onError: (error) => toast.error(isEdit ? 'Update failed' : 'Could not add beneficiary', errorMessage(error)),
  });

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={isEdit ? 'Edit beneficiary' : 'Add beneficiary'}
      description={
        isEdit
          ? 'Changing bank details resets verification. Existing schedules keep their original recipient snapshot.'
          : 'Recipients must be verified before they can receive transfers or schedules.'
      }
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            form={isEdit ? 'edit-beneficiary-form' : 'create-beneficiary-form'}
            type="submit"
            loading={mutation.isPending}
          >
            {isEdit ? 'Save changes' : 'Add beneficiary'}
          </Button>
        </>
      }
    >
      {isEdit ? (
        <form id="edit-beneficiary-form" className="space-y-4" onSubmit={editForm.handleSubmit((values) => mutation.mutate(values))}>
          <Field label="Recipient name" error={editForm.formState.errors.name?.message}>
            <Input {...editForm.register('name')} />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Category" error={editForm.formState.errors.category?.message}>
              <Select {...editForm.register('category')}>
                {CATEGORIES.map((category) => (
                  <option key={category} value={category}>
                    {titleCase(category)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Label" error={editForm.formState.errors.label?.message}>
              <Input placeholder="e.g. Landlord" {...editForm.register('label')} />
            </Field>
          </div>
          {!editing?.walletUserId ? (
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="Account number" error={editForm.formState.errors.accountNumber?.message}>
                <Input {...editForm.register('accountNumber')} />
              </Field>
              <Field label="Bank code" error={editForm.formState.errors.bankCode?.message}>
                <Input {...editForm.register('bankCode')} />
              </Field>
              <Field label="Bank name" error={editForm.formState.errors.bankName?.message}>
                <Input {...editForm.register('bankName')} />
              </Field>
            </div>
          ) : null}
          <Field label="Transaction PIN" error={editForm.formState.errors.pin?.message} hint="Required to save edits. Demo PIN: 1234">
            <Input type="password" inputMode="numeric" maxLength={6} {...editForm.register('pin')} />
          </Field>
        </form>
      ) : (
        <form id="create-beneficiary-form" className="space-y-4" onSubmit={createForm.handleSubmit((values) => mutation.mutate(values))}>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => createForm.setValue('mode', 'WALLET')}
              className={cn(
                'focus-ring flex items-center gap-2 rounded-xl border p-3 text-left text-sm font-semibold transition',
                mode === 'WALLET' ? 'border-brand-400 bg-brand-50 text-brand-700' : 'border-slate-200 text-slate-600 hover:bg-slate-50',
              )}
            >
              <Wallet className="h-4 w-4" /> Platform wallet
            </button>
            <button
              type="button"
              onClick={() => createForm.setValue('mode', 'BANK')}
              className={cn(
                'focus-ring flex items-center gap-2 rounded-xl border p-3 text-left text-sm font-semibold transition',
                mode === 'BANK' ? 'border-brand-400 bg-brand-50 text-brand-700' : 'border-slate-200 text-slate-600 hover:bg-slate-50',
              )}
            >
              <Landmark className="h-4 w-4" /> Bank account
            </button>
          </div>

          <Field label="Recipient name" error={createForm.formState.errors.name?.message}>
            <Input placeholder="Chidi Balogun" {...createForm.register('name')} />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Category" error={createForm.formState.errors.category?.message}>
              <Select {...createForm.register('category')}>
                {CATEGORIES.map((category) => (
                  <option key={category} value={category}>
                    {titleCase(category)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Label (optional)" error={createForm.formState.errors.label?.message}>
              <Input placeholder="e.g. Landlord" {...createForm.register('label')} />
            </Field>
          </div>

          {mode === 'WALLET' ? (
            <Field label="Wallet email" error={createForm.formState.errors.walletEmail?.message} hint="Use payee@demo.spp.local or business@demo.spp.local.">
              <Input type="email" placeholder="payee@demo.spp.local" {...createForm.register('walletEmail')} />
            </Field>
          ) : (
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="Account number" error={createForm.formState.errors.accountNumber?.message}>
                <Input placeholder="0123456789" {...createForm.register('accountNumber')} />
              </Field>
              <Field label="Bank code" error={createForm.formState.errors.bankCode?.message}>
                <Input placeholder="058" {...createForm.register('bankCode')} />
              </Field>
              <Field label="Bank name" error={createForm.formState.errors.bankName?.message}>
                <Input placeholder="GTBank" {...createForm.register('bankName')} />
              </Field>
            </div>
          )}

          <div className="flex items-center justify-between rounded-xl border border-slate-200 p-3.5">
            <div>
              <p className="text-sm font-semibold text-slate-800">Auto-verify in simulation</p>
              <p className="text-xs text-slate-500">Skip the manual verification step for demo recipients.</p>
            </div>
            <Switch checked={createForm.watch('autoVerify')} onCheckedChange={(value) => createForm.setValue('autoVerify', value)} />
          </div>
        </form>
      )}
    </Dialog>
  );
}

export function BeneficiariesPage() {
  const navigate = useNavigate();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [search, setSearch] = React.useState('');
  const [category, setCategory] = React.useState('');
  const [page, setPage] = React.useState(1);
  const [formOpen, setFormOpen] = React.useState(false);
  const [editing, setEditing] = React.useState<Beneficiary | null>(null);
  const [deleting, setDeleting] = React.useState<Beneficiary | null>(null);
  const [verifying, setVerifying] = React.useState<Beneficiary | null>(null);
  const [verifyPin, setVerifyPin] = React.useState('');
  const [transferFor, setTransferFor] = React.useState<string | null>(null);

  React.useEffect(() => setPage(1), [search, category]);

  const query = useQuery({
    queryKey: ['beneficiaries', { search, category, page }],
    queryFn: async () => {
      const params = new URLSearchParams({ page: String(page), pageSize: '10' });
      if (search) params.set('search', search);
      if (category) params.set('category', category);
      const response = await api.get<Beneficiary[]>(`/beneficiaries?${params.toString()}`);
      return { items: response.data, meta: response.meta };
    },
  });

  const verifyMutation = useMutation({
    mutationFn: async ({ id, pin }: { id: string; pin: string }) => (await api.post<Beneficiary>(`/beneficiaries/${id}/verify`, { pin })).data,
    onSuccess: (data) => {
      toast.success('Beneficiary verified', `${data.name} can now receive payments.`);
      setVerifying(null);
      setVerifyPin('');
      void queryClient.invalidateQueries({ queryKey: ['beneficiaries'] });
    },
    onError: (error) => toast.error('Verification failed', errorMessage(error)),
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => api.delete(`/beneficiaries/${id}`),
    onSuccess: () => {
      toast.success('Beneficiary deleted');
      setDeleting(null);
      void queryClient.invalidateQueries({ queryKey: ['beneficiaries'] });
    },
    onError: (error) => toast.error('Could not delete beneficiary', errorMessage(error)),
  });

  return (
    <div>
      <PageHeader
        title="Beneficiaries"
        description="Recipients for transfers, schedules and installments. Bank-detail changes require re-verification."
        actions={
          <Button
            onClick={() => {
              setEditing(null);
              setFormOpen(true);
            }}
          >
            <Plus className="h-4 w-4" /> Add beneficiary
          </Button>
        }
      />

      <Card>
        <div className="flex flex-wrap items-center gap-3 border-b border-slate-100 p-4">
          <div className="relative min-w-[220px] flex-1">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search by name or label" className="pl-9" />
          </div>
          <Select value={category} onChange={(event) => setCategory(event.target.value)} className="w-full sm:w-48">
            <option value="">All categories</option>
            {CATEGORIES.map((item) => (
              <option key={item} value={item}>
                {titleCase(item)}
              </option>
            ))}
          </Select>
        </div>

        {query.isLoading ? (
          <TableSkeleton rows={6} cols={5} />
        ) : query.isError ? (
          <ErrorState message="Beneficiaries could not be loaded." onRetry={() => query.refetch()} />
        ) : query.data?.items.length === 0 ? (
          <EmptyState
            title="No beneficiaries found"
            description={search || category ? 'Try a different filter.' : 'Add a wallet or bank recipient to start paying.'}
            icon={Users}
            action={
              <Button
                size="sm"
                onClick={() => {
                  setEditing(null);
                  setFormOpen(true);
                }}
              >
                <Plus className="h-4 w-4" /> Add beneficiary
              </Button>
            }
          />
        ) : (
          <>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Recipient</th>
                    <th>Category</th>
                    <th>Destination</th>
                    <th>Status</th>
                    <th>Added</th>
                    <th className="text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {query.data?.items.map((beneficiary) => (
                    <tr key={beneficiary.id}>
                      <td>
                        <div className="flex items-center gap-3">
                          <div className="flex h-9 w-9 items-center justify-center rounded-full bg-slate-100 text-slate-500">
                            {beneficiary.walletUserId ? <UserRound className="h-4 w-4" /> : <Building2 className="h-4 w-4" />}
                          </div>
                          <div>
                            <p className="font-semibold text-slate-800">{beneficiary.name}</p>
                            <p className="text-xs text-slate-400">{beneficiary.label ?? '—'}</p>
                          </div>
                        </div>
                      </td>
                      <td><span className="text-xs font-medium text-slate-600">{titleCase(beneficiary.category)}</span></td>
                      <td>
                        {beneficiary.walletUserId ? (
                          <span className="inline-flex items-center gap-1.5 text-xs text-slate-600">
                            <Wallet className="h-3.5 w-3.5 text-brand-500" /> Platform wallet
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 text-xs text-slate-600">
                            <Landmark className="h-3.5 w-3.5 text-slate-400" /> {beneficiary.bankName ?? 'Bank'} · {beneficiary.accountNumber}
                          </span>
                        )}
                      </td>
                      <td><StatusBadge status={beneficiary.verificationStatus} /></td>
                      <td className="whitespace-nowrap text-xs text-slate-500">{formatDate(beneficiary.createdAt)}</td>
                      <td>
                        <div className="flex items-center justify-end gap-1">
                          {beneficiary.verificationStatus !== 'VERIFIED' ? (
                            <Button
                              variant="soft"
                              size="sm"
                              onClick={() => {
                                setVerifying(beneficiary);
                                setVerifyPin('');
                              }}
                            >
                              <BadgeCheck className="h-3.5 w-3.5" /> Verify
                            </Button>
                          ) : null}
                          <Button variant="ghost" size="icon" title="Send money" onClick={() => setTransferFor(beneficiary.id)}>
                            <Send className="h-4 w-4" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            title="Edit beneficiary"
                            onClick={() => {
                              setEditing(beneficiary);
                              setFormOpen(true);
                            }}
                          >
                            <Pencil className="h-4 w-4" />
                          </Button>
                          <Button variant="ghost" size="icon" title="Delete beneficiary" onClick={() => setDeleting(beneficiary)}>
                            <Trash2 className="h-4 w-4 text-rose-500" />
                          </Button>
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
              label="beneficiaries"
            />
          </>
        )}
      </Card>

      <div className="mt-4 flex flex-wrap items-center gap-2 text-xs text-slate-500">
        <Mail className="h-3.5 w-3.5" />
        Need a demo recipient? Add <button className="font-semibold text-brand-600" onClick={() => navigate('/payee')}>the payee account</button> by email.
      </div>

      <BeneficiaryForm open={formOpen} onOpenChange={setFormOpen} editing={editing} />

      <Dialog
        open={Boolean(verifying)}
        onOpenChange={(open) => !open && setVerifying(null)}
        title="Verify beneficiary"
        description={`Confirm your PIN to verify ${verifying?.name ?? 'this recipient'} in the simulation.`}
        footer={
          <>
            <Button variant="outline" onClick={() => setVerifying(null)}>
              Cancel
            </Button>
            <Button
              loading={verifyMutation.isPending}
              onClick={() => verifying && verifyMutation.mutate({ id: verifying.id, pin: verifyPin })}
              disabled={verifyPin.length < 4}
            >
              Verify recipient
            </Button>
          </>
        }
      >
        <Field label="Transaction PIN" hint="Demo PIN: 1234">
          <Input type="password" inputMode="numeric" maxLength={6} value={verifyPin} onChange={(event) => setVerifyPin(event.target.value)} />
        </Field>
      </Dialog>

      <Dialog
        open={Boolean(deleting)}
        onOpenChange={(open) => !open && setDeleting(null)}
        title="Delete beneficiary?"
        description={`${deleting?.name ?? 'This recipient'} will be removed. Active schedules must be cancelled first.`}
        footer={
          <>
            <Button variant="outline" onClick={() => setDeleting(null)}>
              Keep beneficiary
            </Button>
            <Button variant="danger" loading={deleteMutation.isPending} onClick={() => deleting && deleteMutation.mutate(deleting.id)}>
              Delete
            </Button>
          </>
        }
      >
        <div className="rounded-xl bg-rose-50 p-3.5 text-sm text-rose-700">
          This action cannot be undone. Payment history remains intact for audit purposes.
        </div>
      </Dialog>

      <TransferDialog open={Boolean(transferFor)} onOpenChange={(open) => !open && setTransferFor(null)} preselectedBeneficiaryId={transferFor ?? undefined} />
    </div>
  );
}
