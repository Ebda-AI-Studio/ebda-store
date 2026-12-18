/** Pure helpers for the dashboard's period numbers (tested in pulse-format.test.ts). */
import { CHANGE_MAX_PERCENT, CHANGE_MIN_BASE } from '@ebda/shared/change';

type DeltaTone = 'up' | 'down' | 'flat' | 'new' | 'small';

export interface Delta {
  tone: DeltaTone;
  /** Absolute percent, already pct for display (0 when flat or small). */
  percent: number;
  /** Only for tone 'small' (UIUX F6): the two real counts to show in words instead of a percentage. */
  previousCount?: number;
  currentCount?: number;
}

/**
 * A "vs the previous period" change as a tone + pct percent; `null` when the API gave no usable number.
 * Small-base rule (UIUX F6): a percentage needs a previous base of at least CHANGE_MIN_BASE orders and a change of at
 * most CHANGE_MAX_PERCENT; otherwise the tone is 'small' and the caller shows the two real counts in words.
 */
export function toDelta(
  change: number | null | undefined,
  /** Previous-period and current-period totals; the API reports +100% when previous = 0, which is not a percentage. */
  basis?: {
    previous?: number | null;
    current?: number | null;
    /** Order counts for the small-base gate (revenue is judged by the orders behind it). */
    previousCount?: number | null;
    currentCount?: number | null;
  }
): Delta | null {
  if (basis?.previous === 0) {
    // Nothing to compare against: "new" when there is something now, otherwise no delta at all.
    return (basis.current ?? 0) > 0 ? { tone: 'new', percent: 0 } : null;
  }
  if (change === null || change === undefined || !Number.isFinite(change)) return null;
  const pct = Math.round(Math.abs(change));
  const prevCount = basis?.previousCount;
  // A -100% (everything gone) names no previous base: previousOrdersOf cannot derive one from it. When the caller
  // asked for the small-base gate (it passed the current count) and the base is unknown, a percentage is not shown
  // (register FOUND 2026-12-15: «Down 100%» on a base under 10 orders).
  if (typeof basis?.currentCount === 'number' && typeof prevCount !== 'number' && change <= -100)
    return null;
  const smallBase = typeof prevCount === 'number' && prevCount > 0 && prevCount < CHANGE_MIN_BASE;
  if (smallBase || pct > CHANGE_MAX_PERCENT) {
    if (typeof prevCount === 'number' && typeof basis?.currentCount === 'number') {
      return {
        tone: 'small',
        percent: 0,
        previousCount: prevCount,
        currentCount: basis.currentCount,
      };
    }
    return null; // too large to be a real percentage and no counts to put in words
  }
  if (pct === 0) return { tone: 'flat', percent: 0 };
  return { tone: change > 0 ? 'up' : 'down', percent: pct };
}

/**
 * The previous period's order count for the small-base gate. An older cached API response has no `previousOrders`;
 * the gate then silently passed and «Up 200% from 15 orders» showed on a base of 5 (register, ra3 2026-12-14).
 * Derive it from the orders change instead: previous = current / (1 + change/100). Unknown stays undefined.
 */
export function previousOrdersOf(stats: {
  previousOrders?: number | null;
  totalOrders: number;
  ordersChange?: number | null;
}): number | undefined {
  if (typeof stats.previousOrders === 'number' && Number.isFinite(stats.previousOrders)) {
    return stats.previousOrders;
  }
  const c = stats.ordersChange;
  if (typeof c !== 'number' || !Number.isFinite(c) || c <= -100) return undefined;
  const prev = Math.round(stats.totalOrders / (1 + c / 100));
  return Number.isFinite(prev) && prev >= 0 ? prev : undefined;
}

/** Bar heights (0..1) for a sparkline; a flat or empty series draws a flat baseline, never NaN. */
export function sparkBars(values: number[]): number[] {
  const max = Math.max(0, ...values);
  if (max <= 0) return values.map(() => 0);
  return values.map(v => Math.max(0, v) / max);
}
