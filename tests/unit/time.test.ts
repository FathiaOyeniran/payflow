import { describe, expect, it } from 'vitest';
import { DateTime } from 'luxon';
import {
  addRetryInterval,
  generateOccurrences,
  nextExecutionDate,
  startOfDay,
  DEFAULT_TIMEZONE,
} from '../../backend/src/lib/time';

const at = (iso: string, zone = DEFAULT_TIMEZONE) => DateTime.fromISO(iso, { zone }).toJSDate();
const iso = (date: Date) => DateTime.fromJSDate(date, { zone: DEFAULT_TIMEZONE }).toISO();

describe('deterministic recurrence', () => {
  it('clamps month-end dates without drifting into the next month', () => {
    const dates = generateOccurrences({
      startDate: at('2026-01-31T09:00:00'),
      frequency: 'MONTHLY',
      interval: 1,
      maxOccurrences: 4,
      timezone: DEFAULT_TIMEZONE,
    }).map(iso);
    expect(dates).toEqual([
      '2026-01-31T09:00:00.000+01:00',
      '2026-02-28T09:00:00.000+01:00',
      '2026-03-31T09:00:00.000+01:00',
      '2026-04-30T09:00:00.000+01:00',
    ]);
  });

  it('handles leap-day schedules across a non-leap year', () => {
    const dates = generateOccurrences({
      startDate: at('2024-02-29T08:30:00'),
      frequency: 'MONTHLY',
      interval: 12,
      maxOccurrences: 3,
      timezone: DEFAULT_TIMEZONE,
    }).map(iso);
    expect(dates).toEqual([
      '2024-02-29T08:30:00.000+01:00',
      '2025-02-28T08:30:00.000+01:00',
      '2026-02-28T08:30:00.000+01:00',
    ]);
  });

  it('generates deterministic last-Friday occurrences', () => {
    const dates = generateOccurrences({
      startDate: at('2026-01-30T17:00:00'),
      frequency: 'LAST_FRIDAY',
      interval: 1,
      maxOccurrences: 3,
      timezone: DEFAULT_TIMEZONE,
    }).map((date) => DateTime.fromJSDate(date, { zone: DEFAULT_TIMEZONE }).toFormat('yyyy-MM-dd'));
    expect(dates).toEqual(['2026-01-30', '2026-02-27', '2026-03-27']);
  });

  it('respects custom weekdays and interval', () => {
    const dates = generateOccurrences({
      startDate: at('2026-12-01T10:00:00'), // Tuesday
      frequency: 'CUSTOM',
      interval: 1,
      customDays: [1, 5], // Monday and Friday
      maxOccurrences: 4,
      timezone: DEFAULT_TIMEZONE,
    }).map((date) => DateTime.fromJSDate(date, { zone: DEFAULT_TIMEZONE }).toFormat('ccc yyyy-MM-dd'));
    expect(dates).toEqual(['Fri 2026-12-04', 'Mon 2026-12-07', 'Fri 2026-12-11', 'Mon 2026-12-14']);
  });

  it('honours horizon, end date and occurrence cap', () => {
    const dates = generateOccurrences({
      startDate: at('2026-01-01T09:00:00'),
      frequency: 'DAILY',
      horizon: at('2026-01-05T23:59:59'),
      endDate: at('2026-01-04T09:00:00'),
      maxOccurrences: 10,
      timezone: DEFAULT_TIMEZONE,
    });
    expect(dates).toHaveLength(4);
    expect(iso(dates.at(-1)!)).toBe('2026-01-04T09:00:00.000+01:00');
  });

  it('returns a strictly later next execution date', () => {
    const next = nextExecutionDate({
      startDate: at('2026-01-31T09:00:00'),
      after: at('2026-01-31T09:00:00'),
      frequency: 'MONTHLY',
      interval: 1,
      timezone: DEFAULT_TIMEZONE,
    });
    expect(next && iso(next)).toBe('2026-02-28T09:00:00.000+01:00');
  });

  it('computes midnight in the configured timezone', () => {
    expect(iso(startOfDay(at('2026-06-15T23:45:00')))).toBe('2026-06-15T00:00:00.000+01:00');
  });

  it('applies exponential retry backoff with a ceiling', () => {
    const base = new Date('2026-01-01T00:00:00.000Z').getTime();
    expect(addRetryInterval(base, 1).getTime() - base).toBe(5 * 60_000);
    expect(addRetryInterval(base, 2).getTime() - base).toBe(15 * 60_000);
    expect(addRetryInterval(base, 3).getTime() - base).toBe(45 * 60_000);
    expect(addRetryInterval(base, 20).getTime() - base).toBe(24 * 60 * 60_000);
  });
});
