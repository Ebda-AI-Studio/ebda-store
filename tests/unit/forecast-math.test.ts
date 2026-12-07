import { describe, expect, it } from 'vitest';
import {
  backtest,
  chooseMethod,
  confidenceOf,
  forecastPath,
  historyDays,
  likelySpread,
  stockoutIndex,
} from '../../apps/api/src/lib/forecast/math';

describe('forecast math', () => {
  it('constant 2 a day forecasts 60 over 30 days and runs a stock of 20 out on day 10', () => {
    const s = Array.from({ length: 60 }, () => 2);
    const path = forecastPath('moving_avg_28d', s, 1, 30);
    expect(path.reduce((a, b) => a + b, 0)).toBe(60);
    expect(stockoutIndex(path, 20)).toBe(9);
    expect(stockoutIndex(path, 1000)).toBeNull();
  });

  it('a weekly pattern is learned by the backtest: seasonal naive beats a flat average', () => {
    const week = [10, 0, 0, 0, 0, 0, 40];
    const s = Array.from({ length: 70 }, (_, i) => week[i % 7]!);
    expect(chooseMethod(s, 0).method).toBe('seasonal_naive');
    expect(backtest('seasonal_naive', s, 0).wape).toBe(0);
    expect(backtest('moving_avg_28d', s, 0).wape!).toBeGreaterThan(0.3);
  });

  it('an intermittent series never forecasts below zero; Croston is above zero and below the peak size', () => {
    const s = Array.from({ length: 80 }, (_, i) => (i % 9 === 0 ? 5 : 0));
    for (const m of ['croston_sba', 'ses', 'seasonal_naive', 'moving_avg_28d'] as const)
      for (const v of forecastPath(m, s, 0, 14)) expect(v).toBeGreaterThanOrEqual(0);
    expect(forecastPath('croston_sba', s, 0, 1)[0]!).toBeLessThan(5);
    expect(forecastPath('croston_sba', s, 0, 1)[0]!).toBeGreaterThan(0);
  });

  it('is deterministic and history is counted from the first sale', () => {
    const s = [0, 0, 0, 3, 0, 4];
    expect(historyDays(s)).toBe(3);
    expect(historyDays([0, 0])).toBe(0);
    expect(chooseMethod(s, 0)).toEqual(chooseMethod(s, 0));
  });

  it('the same error every week gives a wide range, wide enough to hold that error', () => {
    expect(likelySpread([100, 100, 100, 100], 90 / 7, 1.28)).toBeCloseTo((100 * 90) / 7);
    expect(likelySpread([-100, -100, -100, -100], 1, 1.28)).toBeCloseTo(128);
    // errors that cancel out: the square-root rule on their size
    expect(likelySpread([100, -100, 100, -100], 4, 1.28)).toBeCloseTo(256);
    expect(likelySpread([0, 0, 0, 0], 4, 1.28)).toBe(0);
    expect(likelySpread([], 4, 1.28)).not.toBeNaN();
  });

  it('confidence is low without a score and never high on short history', () => {
    expect(confidenceOf(400, null)).toBe('low');
    expect(confidenceOf(60, 0.1)).toBe('medium');
    expect(confidenceOf(400, 0.1)).toBe('high');
    expect(confidenceOf(400, 0.9)).toBe('low');
  });
});
