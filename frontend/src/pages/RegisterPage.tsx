import * as React from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { ArrowLeft, Building2, CheckCircle2, CreditCard, Loader2, UserRound } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { api, errorMessage } from '@/lib/api';
import type { User } from '@/lib/types';
import { Button, Field, Input, Select } from '@/components/ui';
import { useToast } from '@/components/toast';
import { cn } from '@/lib/utils';

const schema = z
  .object({
    fullName: z.string().min(2, 'Enter your full name').max(120),
    email: z.string().email('Enter a valid email address'),
    phone: z.string().min(8, 'Enter a phone number').max(20),
    accountType: z.enum(['INDIVIDUAL', 'BUSINESS']),
    password: z.string().min(8, 'Use at least 8 characters').max(128),
    confirmPassword: z.string().min(8, 'Confirm your password'),
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: 'Passwords do not match',
    path: ['confirmPassword'],
  });

type FormValues = z.infer<typeof schema>;

export function RegisterPage() {
  const { setUser } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const [error, setError] = React.useState<string | null>(null);
  const [verificationToken, setVerificationToken] = React.useState<string | null>(null);
  const [verifying, setVerifying] = React.useState(false);

  const form = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: { fullName: '', email: '', phone: '', accountType: 'INDIVIDUAL', password: '', confirmPassword: '' },
  });

  const accountType = form.watch('accountType');

  const onSubmit = form.handleSubmit(async (values) => {
    setError(null);
    try {
      const { data } = await api.post<{ user: User; token: string; verificationToken?: string }>('/auth/register', {
        fullName: values.fullName,
        email: values.email,
        phone: values.phone,
        accountType: values.accountType,
        password: values.password,
      });
      setUser(data.user);
      if (data.verificationToken) {
        setVerificationToken(data.verificationToken);
        toast.success('Account created', 'Verify your email to unlock all features.');
      } else {
        navigate('/', { replace: true });
      }
    } catch (err) {
      setError(errorMessage(err));
    }
  });

  const verifyNow = async () => {
    if (!verificationToken) return;
    setVerifying(true);
    try {
      await api.post('/auth/verify-email', { token: verificationToken });
      toast.success('Email verified', 'Your account is now active.');
      navigate('/', { replace: true });
    } catch (err) {
      toast.error('Verification failed', errorMessage(err));
    } finally {
      setVerifying(false);
    }
  };

  if (verificationToken) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 px-5 py-12">
        <div className="surface w-full max-w-lg p-7 text-center">
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-600">
            <CheckCircle2 className="h-7 w-7" />
          </div>
          <h1 className="text-2xl font-bold text-slate-900">Account created</h1>
          <p className="mt-2 text-sm text-slate-500">
            We issued an email verification token. In this simulated environment, you can verify instantly and continue to
            your workspace.
          </p>
          <div className="mt-4 rounded-xl bg-slate-50 p-3 text-left">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Development verification token</p>
            <p className="mt-1 break-all font-mono text-xs text-slate-600">{verificationToken}</p>
          </div>
          <div className="mt-6 flex flex-col gap-2 sm:flex-row sm:justify-center">
            <Button onClick={verifyNow} loading={verifying}>
              Verify and continue
            </Button>
            <Button variant="outline" onClick={() => navigate('/', { replace: true })}>
              Continue unverified
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 px-5 py-8 sm:py-12">
      <div className="mx-auto w-full max-w-xl">
        <Link to="/login" className="mb-6 inline-flex items-center gap-1.5 text-sm font-medium text-slate-500 hover:text-slate-800">
          <ArrowLeft className="h-4 w-4" /> Back to sign in
        </Link>
        <div className="surface p-6 sm:p-8">
          <div className="mb-6 flex items-center gap-2.5">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-600 text-white">
              <CreditCard className="h-5 w-5" />
            </div>
            <div>
              <p className="text-lg font-extrabold tracking-tight text-slate-900">Create your Payflow account</p>
              <p className="text-xs text-slate-500">Set up wallets, schedules and approvals in minutes.</p>
            </div>
          </div>

          <form className="space-y-4" onSubmit={onSubmit}>
            {error ? (
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm font-medium text-rose-700">{error}</div>
            ) : null}

            <div className="grid gap-2 sm:grid-cols-2">
              {[
                { value: 'INDIVIDUAL' as const, title: 'Individual', copy: 'Personal bills & transfers', icon: UserRound },
                { value: 'BUSINESS' as const, title: 'Business', copy: 'Payroll & maker-checker', icon: Building2 },
              ].map((option) => (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => form.setValue('accountType', option.value)}
                  className={cn(
                    'focus-ring flex items-start gap-3 rounded-xl border p-3.5 text-left transition',
                    accountType === option.value
                      ? 'border-brand-400 bg-brand-50/60 ring-1 ring-brand-200'
                      : 'border-slate-200 bg-white hover:border-slate-300',
                  )}
                >
                  <option.icon className="mt-0.5 h-4 w-4 text-brand-600" />
                  <span>
                    <span className="block text-sm font-semibold text-slate-900">{option.title}</span>
                    <span className="block text-xs text-slate-500">{option.copy}</span>
                  </span>
                </button>
              ))}
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Full name" error={form.formState.errors.fullName?.message}>
                <Input placeholder="Ada Okafor" {...form.register('fullName')} />
              </Field>
              <Field label="Phone number" error={form.formState.errors.phone?.message}>
                <Input placeholder="+234 801 000 0000" {...form.register('phone')} />
              </Field>
            </div>
            <Field label="Email address" error={form.formState.errors.email?.message}>
              <Input type="email" placeholder="you@company.com" autoComplete="email" {...form.register('email')} />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Password" error={form.formState.errors.password?.message} hint="At least 8 characters.">
                <Input type="password" autoComplete="new-password" {...form.register('password')} />
              </Field>
              <Field label="Confirm password" error={form.formState.errors.confirmPassword?.message}>
                <Input type="password" autoComplete="new-password" {...form.register('confirmPassword')} />
              </Field>
            </div>

            <Button type="submit" className="w-full" size="lg" loading={form.formState.isSubmitting}>
              <Loader2 className={cn('h-4 w-4', !form.formState.isSubmitting && 'hidden')} />
              Create account
            </Button>
          </form>

          <p className="mt-5 text-center text-sm text-slate-500">
            Already have an account?{' '}
            <Link to="/login" className="font-semibold text-brand-600 hover:text-brand-700">
              Sign in
            </Link>
          </p>
        </div>
        <p className="mt-4 text-center text-xs text-slate-400">New accounts receive a zero-balance NGN wallet and simulation-only access.</p>
      </div>
    </div>
  );
}
