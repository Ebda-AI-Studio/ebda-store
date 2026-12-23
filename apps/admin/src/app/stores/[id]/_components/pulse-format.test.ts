import { describe, it, expect } from 'vitest';
import { toDelta, sparkBars, previousOrdersOf } from './pulse-format';

describe('toDelta', () => {
  it('classifies up, down and flat', () => {
    expect(toDelta(12.4)).toEqual({ tone: 'up', percent: 12 });
    expect(toDelta(-30)).toEqual({ tone: 'down', percent: 30 });
    expect(toDelta(0.2)).toEqual({ tone: 'flat', percent: 0 });
  });
  it('is unknown (null) for missing or non-finite input, never 0%', () => {
    expect(toDelta(null)).toBeNull();
    expect(toDelta(undefined)).toBeNull();
    expect(toDelta(Number.NaN)).toBeNull();
  });
});

describe('toDelta with a previous period of zero (D1)', () => {
  it('is "new", never a percentage, when there is something now and nothing before', () => {
    expect(toDelta(100, { previous: 0, current: 5000 })).toEqual({ tone: 'new', percent: 0 });
  });
  it('is no delta at all when both periods are zero', () => {
    expect(toDelta(0, { previous: 0, current: 0 })).toBeNull();
  });
  it('still shows a real +100% when the previous period had sales', () => {
    expect(toDelta(100, { previous: 2500, current: 5000 })).toEqual({ tone: 'up', percent: 100 });
  });
  it('falls back to the percentage when the API did not send the previous total', () => {
    expect(toDelta(100, { current: 5000 })).toEqual({ tone: 'up', percent: 100 });
  });
});

describe('toDelta small-base rule (UIUX F6)', () => {
  it('a previous base under 10 orders is shown in words, never as 2003%', () => {
    expect(
      toDelta(2003, { previous: 100, current: 2100, previousCount: 1, currentCount: 3 })
    ).toEqual({ tone: 'small', percent: 0, previousCount: 1, currentCount: 3 });
  });
  it('a base of 10 or more keeps the percentage', () => {
    expect(
      toDelta(50, { previous: 10000, current: 15000, previousCount: 100, currentCount: 150 })
    ).toEqual({ tone: 'up', percent: 50 });
    expect(toDelta(20, { previous: 1, current: 1, previousCount: 10, currentCount: 12 })).toEqual({
      tone: 'up',
      percent: 20,
    });
  });
  it('a change above 999% is never a percentage', () => {
    expect(
      toDelta(1500, { previous: 5, current: 80, previousCount: 12, currentCount: 200 })
    ).toEqual({
      tone: 'small',
      percent: 0,
      previousCount: 12,
      currentCount: 200,
    });
    expect(toDelta(1500, { previous: 5, current: 80 })).toBeNull();
  });
});

describe('sparkBars', () => {
  it('normalises to the max', () => {
    expect(sparkBars([0, 5, 10])).toEqual([0, 0.5, 1]);
  });
  it('flat zero series stays zero (no NaN)', () => {
    expect(sparkBars([0, 0])).toEqual([0, 0]);
    expect(sparkBars([])).toEqual([]);
  });
});

describe('STORE-QA-4 toDelta: -100% with an unknown base (register 2026-12-15)', () => {
  it('shows no percentage when the previous order count is unknown', () => {
    expect(toDelta(-100, { previous: undefined, current: 0, currentCount: 0 })).toBeNull();
  });
  it('a known small base still reads in words, and a known large base still shows -100%', () => {
    expect(toDelta(-100, { previous: 4, current: 0, previousCount: 4, currentCount: 0 })).toEqual({
      tone: 'small',
      percent: 0,
      previousCount: 4,
      currentCount: 0,
    });
    expect(toDelta(-100, { previous: 40, current: 0, previousCount: 40, currentCount: 0 })).toEqual(
      { tone: 'down', percent: 100 }
    );
  });
});

describe('previousOrdersOf', () => {
  it('uses the API count when present', () => {
    expect(previousOrdersOf({ previousOrders: 5, totalOrders: 15, ordersChange: 200 })).toBe(5);
  });
  it('derives the base from the orders change when an older response lacks it', () => {
    expect(previousOrdersOf({ totalOrders: 15, ordersChange: 200 })).toBe(5);
    expect(previousOrdersOf({ totalOrders: 15 })).toBeUndefined();
    expect(previousOrdersOf({ totalOrders: 0, ordersChange: -100 })).toBeUndefined();
  });
});
