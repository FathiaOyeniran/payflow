import * as React from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { ArrowRight, CheckCircle2, CreditCard, Eye, EyeOff, Loader2, Sparkles, Zap } from 'lucide-react';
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
  const [showPassword, setShowPassword] = React.useState(false);
  const [rememberMe, setRememberMe] = React.useState(false);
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

  const applyDemo = (account: DemoAccount) => {
    form.setValue('email', account.email);
    form.setValue('password', account.password);
    setError(null);
  };

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-slate-50 px-4 py-10">
      <div className="grid w-full max-w-[900px] items-stretch gap-6 lg:grid-cols-2">
        {/* Left dark feature card */}
        <div className="relative hidden overflow-hidden rounded-3xl bg-slate-950 p-8 text-white shadow-xl lg:flex lg:flex-col lg:justify-between">
          <div className="absolute -left-20 top-1/4 h-72 w-72 rounded-full bg-brand-600/30 blur-3xl" />
          <div className="absolute -right-16 bottom-0 h-80 w-80 rounded-full bg-indigo-500/20 blur-3xl" />

          <div className="relative">
            <div className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/10 px-3 py-1 text-xs font-medium text-slate-200">
              <Sparkles className="h-3.5 w-3.5 text-brand-300" />
              Double-entry ledger · exactly-once execution
            </div>

            <h1 className="mt-6 text-3xl font-bold leading-tight tracking-tight">
              Every payment,
              <br />
              on time and accounted for.
            </h1>

            <p className="mt-3 text-sm leading-relaxed text-slate-300">
              Schedule rent, payroll and bills with deterministic recurrence, protected balances and an auditable ledger. Then
              travel through time to prove it works.
            </p>
          </div>

          <ul className="relative mt-8 space-y-3 text-xs text-slate-300">
            {[
              'Exactly-once scheduling with lease-based workers',
              'Balanced by construction with double-entry ledger',
              'Built for approvals, bulk payroll & beneficiaries',
            ].map((item) => (
              <li key={item} className="flex items-center gap-2.5">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                <span>{item}</span>
              </li>
            ))}
          </ul>
        </div>

        {/* Right white sign-in card */}
        <div className="rounded-3xl border border-slate-200/80 bg-white p-8 shadow-sm">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-600 text-white">
            <CreditCard className="h-5 w-5" />
          </div>

          <h2 className="mt-5 text-2xl font-bold tracking-tight text-slate-900">Sign in to Payflow</h2>
          <p className="mt-1 text-sm text-slate-500">Sign in to manage payments, schedules and approvals.</p>

          <form className="mt-6 space-y-4" onSubmit={onSubmit}>
            {error ? (
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm font-medium text-rose-700">{error}</div>
            ) : null}

            <Field
              label={<span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Email</span>}
              error={form.formState.errors.email?.message}
            >
              <Input
                type="email"
                autoComplete="email"
                placeholder="you@domain.com"
                className="rounded-full px-4"
                {...form.register('email')}
              />
            </Field>

            <Field
              label={<span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Password</span>}
              error={form.formState.errors.password?.message}
            >
              <div className="relative">
                <Input
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  placeholder="••••••••"
                  className="rounded-full px-4 pr-10"
                  {...form.register('password')}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </Field>

            <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-600">
              <input
                type="checkbox"
                checked={rememberMe}
                onChange={(e) => setRememberMe(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 text-brand-600 focus:ring-brand-500"
              />
              Remember me
            </label>

            <Button type="submit" className="w-full rounded-full" size="lg" loading={form.formState.isSubmitting}>
              Sign in
            </Button>
          </form>

          <p className="mt-5 text-center text-xs text-slate-500">
            New here?{' '}
            <Link to="/register" className="font-semibold text-brand-600 hover:text-brand-700">
              Create an account
            </Link>
          </p>
        </div>
      </div>

      {/* Demo accounts bar below the cards */}
      <div className="mt-6 w-full max-w-[900px]">
        <div className="mb-2.5 flex items-center justify-between px-1">
          <p className="text-xs font-bold uppercase tracking-wider text-slate-400">Demo accounts</p>
          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-400">
            <Zap className="h-3 w-3" /> one click · Password: Demo1234! · PIN: 1234
          </span>
        </div>
        {demoAccounts ? (
          <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-5">
            {demoAccounts.map((account) => (
              <button
                key={account.id}
                type="button"
                onClick={() => applyDemo(account)}
                className="focus-ring rounded-2xl border border-slate-200 bg-white p-3 text-left transition hover:border-brand-300 hover:bg-brand-50/40"
              >
                <div className="flex items-center justify-between gap-2">
                  <p className="truncate text-xs font-semibold text-slate-800">{account.fullName}</p>
                  <ArrowRight className="h-3 w-3 shrink-0 text-slate-300" />
                </div>
                <p className="mt-0.5 truncate text-[11px] text-slate-500">{account.email}</p>
                <p className="mt-1 text-[10px] font-bold uppercase tracking-wider text-brand-600">{account.role}</p>
              </button>
            ))}
          </div>
        ) : (
          <div className="flex items-center gap-2 text-xs text-slate-400">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading demo accounts…
          </div>
        )}
      </div>
    </div>
  );
}
