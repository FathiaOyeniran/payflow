import * as React from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation } from '@tanstack/react-query';
import { KeyRound, LockKeyhole, Mail, ShieldCheck, UserRound } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { api, errorMessage } from '@/lib/api';
import { formatDate, titleCase } from '@/lib/format';
import { Alert, Badge, Button, Card, CardContent, CardHeader, CardTitle, Field, Input, PageHeader, StatusBadge } from '@/components/ui';
import { useToast } from '@/components/toast';

const pinSchema = z
  .object({
    pin: z.string().regex(/^\d{4,6}$/, 'Use 4 to 6 digits'),
    confirmation: z.string().regex(/^\d{4,6}$/, 'Use 4 to 6 digits'),
  })
  .refine((data) => data.pin === data.confirmation, { message: 'PINs do not match', path: ['confirmation'] });

type PinValues = z.infer<typeof pinSchema>;

export function SettingsPage() {
  const { user, refresh } = useAuth();
  const toast = useToast();

  const form = useForm<PinValues>({ resolver: zodResolver(pinSchema), defaultValues: { pin: '', confirmation: '' } });

  const pinMutation = useMutation({
    mutationFn: async (values: PinValues) => (await api.post('/auth/pin', values)).data,
    onSuccess: async () => {
      toast.success('Transaction PIN saved', 'Use this PIN when sending money and editing beneficiaries.');
      form.reset();
      await refresh();
    },
    onError: (error) => toast.error('Could not save PIN', errorMessage(error)),
  });

  return (
    <div>
      <PageHeader title="Settings" description="Profile, security and demo environment details for your account." />

      <div className="grid gap-5 xl:grid-cols-[1.4fr_1fr]">
        <div className="space-y-5">
          <Card>
            <CardHeader>
              <div>
                <CardTitle className="flex items-center gap-2">
                  <UserRound className="h-4 w-4 text-slate-400" /> Profile
                </CardTitle>
                <p className="mt-0.5 text-sm text-slate-500">Your identity is managed by the platform auth service.</p>
              </div>
              <StatusBadge status={user?.status} />
            </CardHeader>
            <CardContent className="pt-0">
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Full name</p>
                  <p className="mt-1 text-sm font-medium text-slate-800">{user?.fullName}</p>
                </div>
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Email</p>
                  <p className="mt-1 flex items-center gap-1.5 text-sm font-medium text-slate-800">
                    <Mail className="h-3.5 w-3.5 text-slate-400" /> {user?.email}
                  </p>
                </div>
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Role</p>
                  <p className="mt-1"><Badge tone="brand">{titleCase(user?.role)}</Badge></p>
                </div>
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Account type</p>
                  <p className="mt-1"><Badge tone="neutral">{titleCase(user?.accountType)}</Badge></p>
                </div>
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Member since</p>
                  <p className="mt-1 text-sm text-slate-700">{user?.createdAt ? formatDate(user.createdAt) : '—'}</p>
                </div>
                {user?.business ? (
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Business</p>
                    <p className="mt-1 text-sm font-medium text-slate-800">{user.business.name} · {titleCase(user.business.role)}</p>
                  </div>
                ) : null}
              </div>
              {user?.status === 'PENDING_VERIFICATION' ? (
                <Alert tone="warning" title="Email verification pending" className="mt-4">
                  This demo still permits wallet activity, but production would require verification before financial actions.
                </Alert>
              ) : null}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <div>
                <CardTitle className="flex items-center gap-2">
                  <KeyRound className="h-4 w-4 text-slate-400" /> Transaction PIN
                </CardTitle>
                <p className="mt-0.5 text-sm text-slate-500">The PIN authorises transfers, beneficiary edits and verification.</p>
              </div>
              <Badge tone={user?.hasPin ? 'success' : 'warning'}>{user?.hasPin ? 'PIN set' : 'No PIN'}</Badge>
            </CardHeader>
            <CardContent className="pt-0">
              <form className="grid gap-4 sm:grid-cols-2" onSubmit={form.handleSubmit((values) => pinMutation.mutate(values))}>
                <Field label="New PIN" error={form.formState.errors.pin?.message} hint="4 to 6 digits.">
                  <Input type="password" inputMode="numeric" maxLength={6} autoComplete="new-password" {...form.register('pin')} />
                </Field>
                <Field label="Confirm PIN" error={form.formState.errors.confirmation?.message}>
                  <Input type="password" inputMode="numeric" maxLength={6} autoComplete="new-password" {...form.register('confirmation')} />
                </Field>
                <div className="sm:col-span-2">
                  <Button type="submit" loading={pinMutation.isPending}>
                    <LockKeyhole className="h-4 w-4" /> Save transaction PIN
                  </Button>
                </div>
              </form>
              <p className="mt-3 text-xs text-slate-400">Demo accounts use PIN 1234. PIN hashes are bcrypt-protected and never returned by the API.</p>
            </CardContent>
          </Card>
        </div>

        <div className="space-y-5">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-emerald-500" /> Security posture
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 pt-0 text-sm">
              {[
                ['HTTP-only cookie session', 'JWT is not exposed to JavaScript.'],
                ['Bcrypt credentials', 'Passwords and PINs are hashed with cost 10.'],
                ['Rate limiting', 'API requests are throttled in production mode.'],
                ['Role-based access', 'Admin routes require the ADMIN role.'],
                ['Ledger verification', 'Every wallet checks against its ledger accounts.'],
              ].map(([title, copy]) => (
                <div key={title} className="flex items-start gap-2.5">
                  <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-500" />
                  <div>
                    <p className="font-medium text-slate-800">{title}</p>
                    <p className="text-xs text-slate-500">{copy}</p>
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Demo environment</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 pt-0 text-sm text-slate-600">
              <p className="rounded-xl bg-amber-50 p-3 text-xs text-amber-800">
                This workspace is a simulation. Provider adapters run in test mode and no real funds move.
              </p>
              <div className="space-y-1.5 text-xs">
                <p><span className="font-semibold text-slate-700">Payer:</span> payer@demo.spp.local</p>
                <p><span className="font-semibold text-slate-700">Business:</span> business@demo.spp.local</p>
                <p><span className="font-semibold text-slate-700">Payee:</span> payee@demo.spp.local</p>
                <p><span className="font-semibold text-slate-700">Approver:</span> approver@demo.spp.local</p>
                <p><span className="font-semibold text-slate-700">Admin:</span> admin@demo.spp.local</p>
                <p className="pt-1 text-slate-400">Password Demo1234! · PIN 1234</p>
              </div>
            </CardContent>
          </Card>

          <Alert tone="info" title="Need to test time-based behaviour?">
            Sign in as the admin and open <span className="font-semibold">Time travel</span> to advance the simulated clock,
            force failures, or trigger the scheduler safely.
          </Alert>
        </div>
      </div>
    </div>
  );
}
