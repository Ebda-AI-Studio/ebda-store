import { describe, expect, it } from 'vitest';
import { intervalsCovered, PERIOD_TOLERANCE_MS } from '../../apps/api/src/services/billing/period';

const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const DAY = 86_400_000;

describe('intervalsCovered: intervals an explicit manual period spans, rounded up, with the 3-day tolerance (PERIOD-TOLERANCE-1)', () => {
  it('the tolerance is fixed at 3 days', () => {
    expect(PERIOD_TOLERANCE_MS).toBe(3 * DAY);
  });
  it('a span of exactly one interval is 1; one month + 3 days is still 1; one month + 4 days is 2', () => {
    expect(intervalsCovered(d('2026-03-10'), d('2026-04-10'), 'monthly')).toBe(1);
    expect(intervalsCovered(d('2026-03-10'), d('2026-04-13'), 'monthly')).toBe(1);
    expect(intervalsCovered(d('2026-03-10'), new Date('2026-04-13T00:00:01.000Z'), 'monthly')).toBe(
      2
    );
    expect(intervalsCovered(d('2026-03-10'), d('2026-04-14'), 'monthly')).toBe(2);
  });
  it('a span shorter than an interval is still 1 (never 0)', () => {
    expect(intervalsCovered(d('2026-03-10'), d('2026-03-11'), 'monthly')).toBe(1);
  });
  it('an operator\'s "a month" of 30 days is 1 interval from any start day, Jan 29-31 included', () => {
    for (const day of ['2026-01-29', '2026-01-30', '2026-01-31', '2026-03-31', '2026-12-31']) {
      const start = d(day);
      expect(intervalsCovered(start, new Date(+start + 30 * DAY), 'monthly'), day).toBe(1);
    }
  });
  it('month-end clamps: Jan 31 -> Feb 28 is 1, Mar 3 is 1, Mar 4 is 2, Mar 31 is 2, Apr 3 is 2, Apr 4 is 3', () => {
    expect(intervalsCovered(d('2026-01-31'), d('2026-02-28'), 'monthly')).toBe(1);
    expect(intervalsCovered(d('2026-01-31'), d('2026-03-03'), 'monthly')).toBe(1);
    expect(intervalsCovered(d('2026-01-31'), d('2026-03-04'), 'monthly')).toBe(2);
    expect(intervalsCovered(d('2026-01-31'), d('2026-03-31'), 'monthly')).toBe(2);
    expect(intervalsCovered(d('2026-01-31'), d('2026-04-03'), 'monthly')).toBe(2);
    expect(intervalsCovered(d('2026-01-31'), d('2026-04-04'), 'monthly')).toBe(3);
  });
  it('leap years: Jan 31 2028 -> Feb 29 2028 is 1; a Feb 29 2028 start: yearly to Feb 28 2029 is 1, Mar 3 2029 is 1, Mar 4 2029 is 2', () => {
    expect(intervalsCovered(d('2028-01-31'), d('2028-02-29'), 'monthly')).toBe(1);
    expect(intervalsCovered(d('2028-02-29'), d('2029-02-28'), 'yearly')).toBe(1);
    expect(intervalsCovered(d('2028-02-29'), d('2029-03-03'), 'yearly')).toBe(1);
    expect(intervalsCovered(d('2028-02-29'), d('2029-03-04'), 'yearly')).toBe(2);
  });
  it('a Feb 29 start, monthly: Mar 29 is 1, Apr 1 is 1, Apr 2 is 2 (counted from the 29th)', () => {
    expect(intervalsCovered(d('2028-02-29'), d('2028-03-29'), 'monthly')).toBe(1);
    expect(intervalsCovered(d('2028-02-29'), d('2028-04-01'), 'monthly')).toBe(1);
    expect(intervalsCovered(d('2028-02-29'), d('2028-04-02'), 'monthly')).toBe(2);
  });
  it('yearly: 12 months is 1 interval, 12 months + 3 days is 1, + 4 days is 2, 24 months is 2', () => {
    expect(intervalsCovered(d('2026-05-05'), d('2027-05-05'), 'yearly')).toBe(1);
    expect(intervalsCovered(d('2026-05-05'), d('2027-05-08'), 'yearly')).toBe(1);
    expect(intervalsCovered(d('2026-05-05'), d('2027-05-09'), 'yearly')).toBe(2);
    expect(intervalsCovered(d('2026-05-05'), d('2028-05-05'), 'yearly')).toBe(2);
  });
  it('a huge span stops at max + 1 instead of looping', () => {
    expect(intervalsCovered(d('2026-01-01'), d('9999-01-01'), 'monthly', 120)).toBe(121);
  });
});
