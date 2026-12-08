/**
 * Sales forecasting maths (docs/plans/2026-11-14-sales-forecasting.md section 2). PURE: integers or plain numbers in, numbers
 * out, no Date, no I/O. Days are array indices (oldest first); `startDow` is the weekday (0-6) of index 0, so Cairo-day
 * bucketing stays with the caller. The model is chosen by a rolling-origin backtest on the series itself, never by a label.
 * No model invents a number: below the minimum history the callers say "not enough sales yet".
 */

export type ForecastMethod = 'seasonal_naive' | 'ses' | 'croston_sba' | 'moving_avg_28d';

/** Order = tie-break order: simpler first. */
export const METHODS: readonly ForecastMethod[] = [
  'moving_avg_28d',
  'seasonal_naive',
  'ses',
  'croston_sba',
];

const mean = (xs: number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

/** Forecast of `horizon` days that follow `series` (index series.length is the first forecast day). Never negative. */
export function forecastPath(
  method: ForecastMethod,
  series: number[],
  startDow: number,
  horizon: number
): number[] {
  const n = series.length;
  if (n === 0) return Array.from({ length: horizon }, () => 0);
  if (method === 'moving_avg_28d') {
    const m = mean(series.slice(-28));
    return Array.from({ length: horizon }, () => m);
  }
  if (method === 'ses') {
    const a = 0.3;
    let level = series[0]!;
    for (let i = 1; i < n; i++) level = a * series[i]! + (1 - a) * level;
    return Array.from({ length: horizon }, () => level);
  }
  if (method === 'croston_sba') {
    const a = 0.1;
    let z = 0;
    let p = 0;
    let q = 1;
    let seeded = false;
    for (let i = 0; i < n; i++) {
      if (series[i]! > 0) {
        if (!seeded) {
          z = series[i]!;
          p = q;
          seeded = true;
        } else {
          z = a * series[i]! + (1 - a) * z;
          p = a * q + (1 - a) * p;
        }
        q = 1;
      } else q += 1;
    }
    const f = seeded ? ((1 - a / 2) * z) / p : 0;
    return Array.from({ length: horizon }, () => f);
  }
  // seasonal_naive: the same weekday over the last 4 weeks
  const out: number[] = [];
  for (let h = 0; h < horizon; h++) {
    const same: number[] = [];
    for (let k = 1; same.length < 4; k++) {
      const idx = n + h - 7 * k;
      if (idx < 0) break;
      if (idx < n) same.push(series[idx]!);
    }
    out.push(same.length ? mean(same) : mean(series.slice(-28)));
  }
  void startDow; // the weekday of an index is implied by its distance in whole weeks
  return out;
}

interface Backtest {
  /** sum|actual - forecast| / sum actual over all origins; null when nothing sold in the test days */
  wape: number | null;
  /** actual - forecast per test day, all origins */
  residuals: number[];
  /** actual - forecast per origin (sum over the horizon) */
  horizonErrors: number[];
  origins: number;
}

/** Rolling origin: `origins` cut points stepping back `step` days, forecast `horizon` days from each, train >= `minTrain`. */
export function backtest(
  method: ForecastMethod,
  series: number[],
  startDow: number,
  opts: { origins?: number; step?: number; horizon?: number; minTrain?: number } = {}
): Backtest {
  const { origins = 4, step = 7, horizon = 7, minTrain = 14 } = opts;
  const n = series.length;
  const residuals: number[] = [];
  const horizonErrors: number[] = [];
  let absErr = 0;
  let actualSum = 0;
  let used = 0;
  for (let o = 0; o < origins; o++) {
    const cut = n - horizon - o * step;
    if (cut < minTrain) break;
    const f = forecastPath(method, series.slice(0, cut), startDow, horizon);
    let he = 0;
    for (let h = 0; h < horizon; h++) {
      const a = series[cut + h]!;
      const r = a - f[h]!;
      residuals.push(r);
      absErr += Math.abs(r);
      actualSum += a;
      he += r;
    }
    horizonErrors.push(he);
    used += 1;
  }
  return {
    wape: used > 0 && actualSum > 0 ? absErr / actualSum : null,
    residuals,
    horizonErrors,
    origins: used,
  };
}

export interface Chosen {
  method: ForecastMethod;
  test: Backtest;
}

/** The method with the lowest backtest WAPE; ties and unscorable series go to the simpler method. */
export function chooseMethod(series: number[], startDow: number): Chosen {
  let best: Chosen | null = null;
  for (const m of METHODS) {
    const test = backtest(m, series, startDow);
    if (
      !best ||
      (test.wape !== null && (best.test.wape === null || test.wape < best.test.wape - 1e-9))
    )
      best = { method: m, test };
  }
  return best!;
}

/**
 * How far the sum of the next `periods` may be from its forecast, from the errors of past periods. The size of the errors is their
 * root mean square (NOT their deviation from their own mean), so a method that is wrong by the same amount every time is not
 * called certain. Random errors grow with the square root of the periods; a steady error adds up in full, so the spread is
 * never smaller than the average error times the periods.
 */
export function likelySpread(errors: number[], periods: number, z: number): number {
  const rms = Math.sqrt(mean(errors.map(e => e * e)));
  return Math.max(z * rms * Math.sqrt(periods), Math.abs(mean(errors)) * periods);
}

/** Days from the first non-zero entry to the end of the series (0 when nothing ever sold). */
export function historyDays(series: number[]): number {
  const first = series.findIndex(x => x > 0);
  return first < 0 ? 0 : series.length - first;
}

/** Index (0 = first forecast day) of the day cumulative forecast demand reaches `stock`; null = not within the path. */
export function stockoutIndex(path: number[], stock: number): number | null {
  if (stock <= 0) return 0;
  let cum = 0;
  for (let i = 0; i < path.length; i++) {
    cum += path[i]!;
    if (cum >= stock) return i;
  }
  return null;
}

export type Confidence = 'low' | 'medium' | 'high';

/** Constants set 2026-12-07 (plan 2.2 item 6); change only with measured evidence. */
export function confidenceOf(historyDaysN: number, wape: number | null): Confidence {
  if (wape === null) return 'low';
  if (historyDaysN >= 182 && wape <= 0.35) return 'high';
  if (historyDaysN >= 56 && wape <= 0.6) return 'medium';
  return 'low';
}
