export type Money = string | number | bigint;

const naira = new Intl.NumberFormat('en-NG', {
  style: 'currency',
  currency: 'NGN',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export function formatMoney(minor: Money | null | undefined): string {
  if (minor === null || minor === undefined || minor === '') return naira.format(0);
  const value = typeof minor === 'bigint' ? Number(minor) : Number(minor);
  if (!Number.isFinite(value)) return naira.format(0);
  return naira.format(value / 100);
}

export function formatMoneyCompact(minor: Money | null | undefined): string {
  const value = Number(minor ?? 0) / 100;
  if (!Number.isFinite(value)) return '₦0';
  if (Math.abs(value) >= 1_000_000) return `₦${(value / 1_000_000).toFixed(1)}m`;
  if (Math.abs(value) >= 1_000) return `₦${(value / 1_000).toFixed(1)}k`;
  return `₦${value.toFixed(0)}`;
}

export function formatNairaInput(minor: Money | null | undefined): string {
  if (minor === null || minor === undefined) return '';
  const value = Number(minor) / 100;
  return Number.isFinite(value) ? value.toFixed(2) : '';
}

export function formatDate(value: string | Date | null | undefined, opts: Intl.DateTimeFormatOptions = {}): string {
  if (!value) return '—';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('en-NG', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    ...opts,
  }).format(date);
}

export function formatDateTime(value: string | Date | null | undefined): string {
  return formatDate(value, { hour: '2-digit', minute: '2-digit' });
}

export function formatRelative(value: string | Date | null | undefined): string {
  if (!value) return '—';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  const diff = date.getTime() - Date.now();
  const abs = Math.abs(diff);
  const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  if (abs < 60_000) return rtf.format(Math.round(diff / 1000), 'second');
  if (abs < 3_600_000) return rtf.format(Math.round(diff / 60_000), 'minute');
  if (abs < 86_400_000) return rtf.format(Math.round(diff / 3_600_000), 'hour');
  if (abs < 2_592_000_000) return rtf.format(Math.round(diff / 86_400_000), 'day');
  if (abs < 31_536_000_000) return rtf.format(Math.round(diff / 2_592_000_000), 'month');
  return rtf.format(Math.round(diff / 31_536_000_000), 'year');
}

export function toDateTimeLocal(value?: string | Date | null): string {
  const date = value ? new Date(value) : new Date(Date.now() + 86_400_000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function titleCase(value?: string | null): string {
  if (!value) return '—';
  return value
    .toLowerCase()
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

export function percent(value: number): string {
  return `${Math.round(value)}%`;
}
