import * as React from 'react';
import { AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';
import { cn } from '@/lib/utils';

type ToastTone = 'success' | 'error' | 'info' | 'warning';

interface ToastItem {
  id: number;
  tone: ToastTone;
  title: string;
  message?: string;
}

interface ToastContextValue {
  push: (tone: ToastTone, title: string, message?: string) => void;
  success: (title: string, message?: string) => void;
  error: (title: string, message?: string) => void;
  info: (title: string, message?: string) => void;
  warning: (title: string, message?: string) => void;
}

const ToastContext = React.createContext<ToastContextValue | null>(null);

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = React.useState<ToastItem[]>([]);
  const counter = React.useRef(0);

  const remove = React.useCallback((id: number) => {
    setItems((current) => current.filter((item) => item.id !== id));
  }, []);

  const push = React.useCallback(
    (tone: ToastTone, title: string, message?: string) => {
      const id = ++counter.current;
      setItems((current) => [...current.slice(-3), { id, tone, title, message }]);
      window.setTimeout(() => remove(id), tone === 'error' ? 6500 : 4200);
    },
    [remove],
  );

  const value = React.useMemo<ToastContextValue>(
    () => ({
      push,
      success: (title, message) => push('success', title, message),
      error: (title, message) => push('error', title, message),
      info: (title, message) => push('info', title, message),
      warning: (title, message) => push('warning', title, message),
    }),
    [push],
  );

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="pointer-events-none fixed inset-x-4 bottom-4 z-[100] flex flex-col items-center gap-2 sm:inset-x-auto sm:right-5 sm:items-end">
        {items.map((item) => (
          <div
            key={item.id}
            className={cn(
              'pointer-events-auto flex w-full max-w-sm items-start gap-3 rounded-xl border bg-white p-3.5 shadow-xl animate-fade-in',
              item.tone === 'success' && 'border-emerald-200',
              item.tone === 'error' && 'border-rose-200',
              item.tone === 'info' && 'border-sky-200',
              item.tone === 'warning' && 'border-amber-200',
            )}
          >
            {item.tone === 'success' ? <CheckCircle2 className="mt-0.5 h-5 w-5 text-emerald-500" /> : null}
            {item.tone === 'error' ? <AlertTriangle className="mt-0.5 h-5 w-5 text-rose-500" /> : null}
            {item.tone === 'warning' ? <AlertTriangle className="mt-0.5 h-5 w-5 text-amber-500" /> : null}
            {item.tone === 'info' ? <Info className="mt-0.5 h-5 w-5 text-sky-500" /> : null}
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-slate-900">{item.title}</p>
              {item.message ? <p className="mt-0.5 text-sm text-slate-500">{item.message}</p> : null}
            </div>
            <button className="rounded p-1 text-slate-400 hover:bg-slate-100" onClick={() => remove(item.id)} aria-label="Dismiss">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const context = React.useContext(ToastContext);
  if (!context) throw new Error('useToast must be used inside ToastProvider');
  return context;
}
