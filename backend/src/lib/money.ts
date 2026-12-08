import { badRequest } from '../errors';

/** Parse a human-entered amount ("1,250.50") into integer kobo. */
export function toMinor(input: string | number | bigint): bigint {
  if (typeof input === 'bigint') return input;
  if (typeof input === 'number') {
    if (!Number.isFinite(input) || input < 0) throw badRequest('Invalid amount');
    return BigInt(Math.round(input * 100));
  }
  const cleaned = input.replace(/[^0-9.-]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) throw badRequest('Invalid amount format');
  const [whole, fraction = ''] = cleaned.split('.');
  const kobo = (fraction + '00').slice(0, 2);
  return BigInt(whole) * 100n + BigInt(kobo);
}

export function fromMinor(value: bigint | number | string): number {
  const minor = typeof value === 'bigint' ? value : BigInt(value);
  return Number(minor) / 100;
}

export function formatMoney(value: bigint | number | string, currency = 'NGN'): string {
  const major = fromMinor(value);
  const symbol = currency === 'NGN' ? '₦' : `${currency} `;
  return `${symbol}${major.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function serializeMoney(value: bigint | number | string): string {
  return (typeof value === 'bigint' ? value : BigInt(value)).toString();
}

export function sumMinor(values: bigint[]): bigint {
  return values.reduce((total, value) => total + value, 0n);
}
