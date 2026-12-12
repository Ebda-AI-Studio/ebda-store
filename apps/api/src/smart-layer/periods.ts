/**
 * The assistant's date windows, resolved on the server in the store's day (Africa/Cairo, DST-aware), never by the model. Same presets and same
 * boundaries as the admin's date picker (apps/admin analytics `resolveDateRange`: a window starts at the first instant of its first Cairo day and
 * ends at the last instant of its last Cairo day), and the same analytics service answers, so "today" is the number the admin's Today filter shows.
 * Live 2026-12-07: the model had no clock and no zone, sent nothing, and the tool's default window (this month) came back as "today" (19 vs 10).
 */
import {
  regionDayStart,
  regionDayStartOffset,
  regionMonthStart,
  regionYearMonth,
} from '@ebda/shared';

export const ASSISTANT_PERIODS = [
  'today',
  'yesterday',
  'last_7',
  'last_30',
  'last_90',
  'this_month',
  'last_month',
  'this_year',
] as const;
// pq-allow(unused-export): the type of the exported preset list
export type AssistantPeriod = (typeof ASSISTANT_PERIODS)[number];

const MS = 1;
/** The last instant of the Cairo day that starts at `dayStart`. */
const endOfDayFrom = (dayStart: Date): Date =>
  new Date(regionDayStartOffset(dayStart, 1).getTime() - MS);

// pq-allow(unused-export): asserted by tests/unit/assistant-money-and-periods.test.ts
export function periodRange(period: AssistantPeriod, now: Date): { from: Date; to: Date } {
  const today = regionDayStart(now);
  const endToday = endOfDayFrom(today);
  switch (period) {
    case 'today':
      return { from: today, to: endToday };
    case 'yesterday': {
      const y = regionDayStartOffset(today, -1);
      return { from: y, to: endOfDayFrom(y) };
    }
    case 'last_7':
      return { from: regionDayStartOffset(today, -6), to: endToday };
    case 'last_30':
      return { from: regionDayStartOffset(today, -29), to: endToday };
    case 'last_90':
      return { from: regionDayStartOffset(today, -89), to: endToday };
    case 'this_month':
      return { from: regionMonthStart(regionYearMonth(now)), to: endToday };
    case 'last_month': {
      const thisStart = regionMonthStart(regionYearMonth(now));
      const lastStart = regionMonthStart(regionYearMonth(regionDayStartOffset(thisStart, -1)));
      return { from: lastStart, to: new Date(thisStart.getTime() - MS) };
    }
    case 'this_year':
      return { from: regionMonthStart(`${regionYearMonth(now).slice(0, 4)}-01`), to: endToday };
  }
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
/**
 * A model-sent `from` / `to`: a bare date is a CAIRO calendar day (`from` = its first instant, `to` = its last), not UTC midnight (which made a
 * same-day from/to an empty window and a "today" three hours late). A full ISO instant is passed through unchanged.
 */
// pq-allow(unused-export): asserted by tests/unit/assistant-money-and-periods.test.ts
export function cairoBound(v: string, edge: 'from' | 'to'): string {
  if (!DATE_ONLY.test(v)) return v;
  const d = new Date(`${v}T12:00:00Z`); // noon UTC is the same calendar date in Cairo
  if (Number.isNaN(d.getTime())) return v;
  const start = regionDayStart(d);
  return (edge === 'from' ? start : endOfDayFrom(start)).toISOString();
}

/**
 * `period` (or `from`/`to`) -> the `from`/`to` the Merchant MCP reads take, plus a plain label of the window the figures describe, so the answer
 * names its period. `null` window = nothing sent: the read's own default (this month so far) applies and is named as such.
 */
export function windowArgs(
  a: { period?: unknown; from?: unknown; to?: unknown },
  now: Date
): {
  args: { from?: string; to?: string };
  window: { period: string; from: string | null; to: string | null; timezone: string };
} {
  const tz = 'Africa/Cairo';
  if (typeof a.period === 'string' && (ASSISTANT_PERIODS as readonly string[]).includes(a.period)) {
    const r = periodRange(a.period as AssistantPeriod, now);
    return {
      args: { from: r.from.toISOString(), to: r.to.toISOString() },
      window: {
        period: a.period,
        from: r.from.toISOString(),
        to: r.to.toISOString(),
        timezone: tz,
      },
    };
  }
  if (typeof a.from === 'string') {
    const from = cairoBound(a.from, 'from');
    const to =
      typeof a.to === 'string'
        ? cairoBound(a.to, 'to')
        : periodRange('today', now).to.toISOString();
    return { args: { from, to }, window: { period: 'custom', from, to, timezone: tz } };
  }
  return { args: {}, window: { period: 'this_month_so_far', from: null, to: null, timezone: tz } };
}
