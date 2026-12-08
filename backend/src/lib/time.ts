import { DateTime } from 'luxon';
import type { Frequency } from '@prisma/client';
import { badRequest } from '../errors';

export const DEFAULT_TIMEZONE = 'Africa/Lagos';

export interface OccurrenceOptions {
  startDate: Date;
  endDate?: Date | null;
  maxOccurrences?: number | null;
  frequency: Frequency;
  interval?: number | null;
  customDays?: number[] | string | null;
  timezone?: string;
  /** Generate occurrences no later than this instant. */
  horizon?: Date;
  /** Hard cap on generated occurrences. */
  limit?: number;
}

export function validZone(zone: string): string {
  if (!DateTime.local().setZone(zone).isValid) throw badRequest(`Invalid timezone: ${zone}`);
  return zone;
}

export function inZone(date: Date, zone = DEFAULT_TIMEZONE): DateTime {
  return DateTime.fromJSDate(date, { zone: validZone(zone) });
}

export function startOfDay(date: Date, zone = DEFAULT_TIMEZONE): Date {
  return inZone(date, zone).startOf('day').toJSDate();
}

export function addMinutes(date: Date, minutes: number): Date {
  return new Date(date.getTime() + minutes * 60_000);
}

function parseCustomDays(value: number[] | string | null | undefined): number[] {
  if (!value) return [];
  const days = typeof value === 'string' ? JSON.parse(value) : value;
  if (!Array.isArray(days)) throw badRequest('customDays must be an array of weekdays (1=Monday, 7=Sunday)');
  const clean = days.map(Number).filter((day) => Number.isInteger(day) && day >= 1 && day <= 7);
  return Array.from(new Set(clean)).sort((a, b) => a - b);
}

function lastWeekdayOfMonth(year: number, month: number, weekday: number, zone: string): DateTime {
  const lastDay = DateTime.fromObject({ year, month, day: 1 }, { zone }).endOf('month').startOf('day');
  return lastDay.minus({ days: (lastDay.weekday - weekday + 7) % 7 });
}

/**
 * Deterministic recurrence generation. Uses calendar arithmetic in the schedule's
 * timezone so month ends, leap years and DST transitions are handled correctly.
 */
export function generateOccurrences(options: OccurrenceOptions): Date[] {
  const zone = validZone(options.timezone ?? DEFAULT_TIMEZONE);
  const start = inZone(options.startDate, zone);
  if (!start.isValid) throw badRequest('Invalid start date');
  const interval = Math.max(1, options.interval ?? 1);
  const limit = Math.min(options.limit ?? 5000, 10_000);
  const horizonMs = options.horizon?.getTime() ?? Number.POSITIVE_INFINITY;
  const endMs = options.endDate?.getTime() ?? Number.POSITIVE_INFINITY;
  const maxCount = options.maxOccurrences ?? Number.POSITIVE_INFINITY;

  if (options.frequency === 'ONE_TIME') return [start.toJSDate()];

  const results: Date[] = [];
  const seen = new Set<number>();
  const push = (candidate: DateTime) => {
    const millis = candidate.toMillis();
    if (millis < start.toMillis() || millis > horizonMs || millis > endMs || seen.has(millis)) return;
    seen.add(millis);
    results.push(candidate.toJSDate());
  };

  if (options.frequency === 'DAILY') {
    for (let i = 0; i < limit && results.length < maxCount; i += 1) {
      push(start.plus({ days: interval * i }));
    }
    return results;
  }

  if (options.frequency === 'WEEKLY') {
    for (let i = 0; i < limit && results.length < maxCount; i += 1) {
      push(start.plus({ weeks: interval * i }));
    }
    return results;
  }

  if (options.frequency === 'MONTHLY') {
    for (let i = 0; i < limit && results.length < maxCount; i += 1) {
      const target = start.plus({ months: i * interval });
      const day = Math.min(start.day, target.daysInMonth ?? 28);
      push(target.set({ day }));
    }
    return results;
  }

  if (options.frequency === 'LAST_FRIDAY') {
    for (let i = 0; i < limit && results.length < maxCount; i += 1) {
      const target = start.plus({ months: i * interval });
      const friday = lastWeekdayOfMonth(target.year, target.month, 5, zone);
      push(friday.set({ hour: start.hour, minute: start.minute, second: start.second, millisecond: 0 }));
    }
    return results;
  }

  if (options.frequency === 'CUSTOM') {
    const days = parseCustomDays(options.customDays);
    if (days.length === 0) throw badRequest('Custom schedules require at least one execution weekday');
    const weekStart = start.startOf('week'); // Monday in Luxon
    for (let week = 0; week < limit && results.length < maxCount; week += 1) {
      for (const day of days) {
        if (results.length >= maxCount) break;
        const candidate = weekStart.plus({ weeks: week * interval, days: day - 1 }).set({
          hour: start.hour,
          minute: start.minute,
          second: start.second,
          millisecond: 0,
        });
        push(candidate);
      }
    }
    return results.sort((a, b) => a.getTime() - b.getTime());
  }

  throw badRequest(`Unsupported frequency: ${options.frequency}`);
}

/** Next execution date strictly after the given instant. */
export function nextExecutionDate(options: Omit<OccurrenceOptions, 'horizon'> & { after: Date }): Date | null {
  const zone = validZone(options.timezone ?? DEFAULT_TIMEZONE);
  const afterLocal = inZone(options.after, zone);
  const candidates = generateOccurrences({
    ...options,
    horizon: afterLocal.plus({ years: 2 }).toJSDate(),
    limit: 800,
  });
  return candidates.find((date) => date.getTime() > options.after.getTime()) ?? null;
}

export function addRetryInterval(baseMs: number, attempt: number): Date {
  // Exponential backoff: 5m, 15m, 45m ... with a 24h ceiling.
  const delay = Math.min(24 * 60 * 60_000, 5 * 60_000 * 3 ** Math.max(0, attempt - 1));
  return new Date(baseMs + delay);
}
