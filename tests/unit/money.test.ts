import { describe, expect, it } from 'vitest';
import { fromMinor, formatMoney, serializeMoney, sumMinor, toMinor } from '../../backend/src/lib/money';

describe('integer minor-unit money', () => {
  it('parses naira strings into exact kobo', () => {
    expect(toMinor('1,250.50')).toBe(125050n);
    expect(toMinor('0.01')).toBe(1n);
    expect(toMinor('100')).toBe(10000n);
    expect(toMinor(1250.5)).toBe(125050n);
    expect(toMinor(125050n)).toBe(125050n);
  });

  it('rejects malformed or negative amounts', () => {
    expect(() => toMinor('12.345')).toThrow();
    expect(() => toMinor('-50')).toThrow();
    expect(() => toMinor('abc')).toThrow();
    expect(() => toMinor(Number.NaN)).toThrow();
  });

  it('never loses precision when summing large values', () => {
    const values = Array.from({ length: 10_000 }, () => 9_999_999_999n);
    expect(sumMinor(values)).toBe(99_999_999_990_000n);
  });

  it('serializes and formats from kobo', () => {
    expect(serializeMoney(123456n)).toBe('123456');
    expect(fromMinor('123456')).toBe(1234.56);
    expect(formatMoney(123456n)).toContain('1,234.56');
  });
});
