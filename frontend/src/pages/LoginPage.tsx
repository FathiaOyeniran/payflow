import * as React from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { ArrowRight, CreditCard, Loader2, LockKeyhole, ShieldCheck, Sparkles, Zap } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { api, errorMessage } from '@/lib/api';
import type { DemoAccount } from '@/lib/types';
import { Button, Field, Input } from '@/components/ui';

const schema = z.object({
  email: z.string().email('Enter a valid email address'),
  password: z.string().min(1, 'Enter your password'),
});

type FormValues = z.infer<typeof schema>;

export function LoginPage() {
  const { login, user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [error, setError] = React.useState<string | null>(null);
  const from = (location.state as { from?: string } | null)?.from ?? '/';

  const { data: demoAccounts } = useQuery({
    queryKey: ['demo-accounts'],
    queryFn: async () => (await api.get<DemoAccount[]>('/auth/demo-accounts')).data,
    retry: false,
  });

  const form = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: { email: 'payer@demo.spp.local', password: 'Demo1234!' },
  });

  React.useEffect(() => {
    if (user) navigate(from, { replace: true });
  }, [user, from, navigate]);

  const onSubmit = form.handleSubmit(async (values) => {
    setError(null);
    try {
      await login(values.email, values.password);
      navigate(from, { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    }
  });

  const useDemo = (account: DemoAccount) => {
    form.setValue('email', account.email);
    form.setValue('password', account.password);
    setError(null);
  };

  return (
    <div className="grid min-h-screen bg-white lg:grid-cols-[1.05fr_1fr]">
      <div className="relative hidden overflow-hidden bg-slate-950 p-10 text-white lg:flex lg:flex-col lg:justify-between">
        <div className="absolute -left-24 top-1/4 h-80 w-80 rounded-full bg-brand-600/30 blur-3xl" />
        <div className="absolute -right-20 bottom-0 h-96 w-96 rounded-full bg-indigo-500/20 blur-3xl" />
        <div className="relative">
          <div className="flex items-center gap-2.5">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-500">
              <CreditCard className="h-5 w-5" />
            </div>
            <div>
              <p className="text-lg font-extrabold tracking-tight">Payflow</p>
              <p className="text-[10px] font-semibold uppercase tracking-widest text-slate-400">Scheduled payments platform</p>
            </div>
          </div>
        </div>

        <div className="relative max-w-lg">
          <div className="mb-5 inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/5 px-3 py-1 text-xs font-medium text-brand-200">
            <Sparkles className="h-3.5 w-3.5" />
            Double-entry ledger · exactly-once execution
          </div>
          <h1 className="text-4xl font-bold leading-tight tracking-tight">
            Every payment,
            <br />
            on time and accounted for.
          </h1>
          <p className="mt-4 text-base leading-relaxed text-slate-300">
            Schedule rent, payroll and bills with deterministic recurrence, protected balances and an auditable ledger. Then
            travel through time to prove it works.
          </p>
          <ul className="mt-8 space-y-4 text-sm text-slate-300">
            {[
              ['Exactly-once scheduling', 'Lease-based workers and idempotency keys prevent duplicates.'],
              ['Balanced by construction', 'Every settlement posts to a verifiable double-entry ledger.'],
              ['Built for approvals', 'Bulk payroll, maker-checker and beneficiary snapshots.'],
            ].map(([title, copy]) => (
              <li key={title} className="flex gap-3">
                <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-500/20 text-emerald-300">
                  <ShieldCheck className="h-3.5 w-3.5" />
                </span>
                <span>
                  <span className="font-semibold text-white">{title}.</span> {copy}
                </span>
              </li>
            ))}
          </ul>
        </div>

        <p className="relative text-xs text-slate-500">
          Simulated environment. No real money moves. Demo credentials are seeded for evaluation.
        </p>
      </div>

      <div className="flex items-center justify-center px-5 py-10 sm:px-10">
        <div className="w-full max-w-md">
          <div className="mb-8 lg:hidden">
            <div className="flex items-center gap-2.5">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-600 text-white">
                <CreditCard className="h-5 w-5" />
              </div>
              <p className="text-xl font-extrabold tracking-tight text-slate-900">Payflow</p>
            </div>
          </div>

          <h2 className="text-2xl font-bold tracking-tight text-slate-900">Welcome back</h2>
          <p className="mt-1 text-sm text-slate-500">Sign in to manage payments, schedules and approvals.</p>

          <form className="mt-7 space-y-4" onSubmit={onSubmit}>
            {error ? (
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm font-medium text-rose-700">{error}</div>
            ) : null}
            <Field label="Email address" error={form.formState.errors.email?.message}>
              <Input type="email" autoComplete="email" placeholder="you@company.com" {...form.register('email')} />
            </Field>
            <Field label="Password" error={form.formState.errors.password?.message}>
              <Input type="password" autoComplete="current-password" placeholder="••••••••" {...form.register('password')} />
            </Field>
            <Button type="submit" className="w-full" size="lg" loading={form.formState.isSubmitting}>
              <LockKeyhole className="h-4 w-4" />
              Sign in securely
            </Button>
          </form>

          <p className="mt-4 text-center text-sm text-slate-500">
            New to Payflow?{' '}
            <Link to="/register" className="font-semibold text-brand-600 hover:text-brand-700">
              Create an account
            </Link>
          </p>

          <div className="mt-8">
            <div className="mb-3 flex items-center justify-between">
              <p className="text-xs font-bold uppercase tracking-wider text-slate-400">Demo accounts</p>
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-400">
                <Zap className="h-3 w-3" /> one click
              </span>
            </div>
            {demoAccounts ? (
              <div className="grid gap-2 sm:grid-cols-2">
                {demoAccounts.map((account) => (
                  <button
                    key={account.id}
                    type="button"
                    onClick={() => useDemo(account)}
                    className="focus-ring rounded-xl border border-slate-200 bg-white p-3 text-left transition hover:border-brand-300 hover:bg-brand-50/40"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-sm font-semibold text-slate-800">{account.fullName}</p>
                      <ArrowRight className="h-3.5 w-3.5 text-slate-300" />
                    </div>
                    <p className="mt-0.5 truncate text-xs text-slate-500">{account.email}</p>
                    <p className="mt-1 text-[10px] font-bold uppercase tracking-wider text-brand-600">{account.role}</p>
                  </button>
                ))}
              </div>
            ) : (
              <div className="flex items-center gap-2 text-xs text-slate-400">
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading demo accounts…
              </div>
            )}
            <p className="mt-3 text-center text-xs text-slate-400">Password: Demo1234! · Transaction PIN: 1234</p>
          </div>
        </div>
      </div>
    </div>
  );
}
