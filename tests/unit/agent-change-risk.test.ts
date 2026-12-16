/**
 * Ruling AGENT-MERCHANT-RULE-1: the risk rules that make an assistant's change wait for the merchant. Pure rules, each on and off at its edge.
 */
import { describe, it, expect } from 'vitest';
import { couponReasons, priceReasons, priceHistoryOf } from '@api/mcp/agent-change/risk';
import { AGENT_APPROVAL_DEFAULTS as S } from '@api/mcp/agent-change/settings';

const price = (
  next: number,
  current: number,
  key: 'price' | 'compareAtPrice' = 'price',
  history?: { cuts: number; high: number }
) =>
  priceReasons({
    changes: { [key]: next },
    current: { [key]: current },
    history: { [key]: history },
    s: S,
  });

/**
 * Plays a window through the real journal maths: each event is the assistant setting a price (`a`) or the merchant editing it (`m`,
 * never journaled). An assistant change that raises a reason waits and is NOT applied (the merchant decides); the others run and are journaled.
 */
function play(start: number, events: Array<['a' | 'm', number]>) {
  let live = start;
  const rows: Array<Record<string, { before: unknown; after: unknown }>> = [];
  const outcome: Array<'ran' | 'waited' | 'merchant'> = [];
  for (const [who, to] of events) {
    if (who === 'm') {
      live = to;
      outcome.push('merchant');
      continue;
    }
    const reasons = priceReasons({
      changes: { price: to },
      current: { price: live },
      history: { price: priceHistoryOf(rows, 'price') },
      s: S,
    });
    if (reasons.length) {
      outcome.push('waited');
      continue;
    }
    rows.push({ price: { before: live, after: to } });
    live = to;
    outcome.push('ran');
  }
  return outcome;
}

describe('price rules', () => {
  it('a drop of exactly the limit is allowed, one piastre more is not', () => {
    expect(price(8000, 10000)).toEqual([]); // 20.00 percent
    expect(price(7999, 10000)).toEqual(['price_drop']);
  });
  it('(c) a small single cut stays instant', () => {
    expect(play(10000, [['a', 9500]])).toEqual(['ran']);
    expect(play(10000, [['a', 9000]])).toEqual(['ran']);
  });
  it('(a) stepped assistant cuts add up: the step that crosses the line waits', () => {
    // 10000 -> 9000 -> 8100 -> 7300: each step is about 10 percent of the live price, the sum of cuts reaches 27 percent of the high mark
    expect(
      play(10000, [
        ['a', 9000],
        ['a', 8100],
        ['a', 7300],
      ])
    ).toEqual(['ran', 'ran', 'waited']);
    // many tiny steps
    const steps = Array.from(
      { length: 12 },
      (_, i) => ['a', 10000 - (i + 1) * 300] as ['a', number]
    );
    const out = play(10000, steps);
    expect(out.slice(0, 6).every(o => o === 'ran')).toBe(true); // 1800 cut: 18 percent
    expect(out.slice(6)).not.toContain('ran'); // 21 percent and beyond waits (the applied cuts stay at 1800)
  });
  it('(b) a merchant raise mid-window neither resets the sum nor hides the cuts', () => {
    // assistant cuts 10000 -> 9000 -> 8200 (18 percent so far); the merchant raises to 10000; the assistant's next cut of 500 makes the
    // cumulative cut 2300 of a high mark of 10000: waits, although 500 alone is 5 percent
    expect(
      play(10000, [
        ['a', 9000],
        ['a', 8200],
        ['m', 10000],
        ['a', 9500],
      ])
    ).toEqual(['ran', 'ran', 'merchant', 'waited']);
    // the merchant raises first to a much higher price and the assistant steps down from there: the high mark is the raised price
    expect(
      play(1000, [
        ['a', 950],
        ['m', 10000],
        ['a', 9000],
        ['a', 8100],
        ['a', 7300],
      ])
    ).toEqual(['ran', 'merchant', 'ran', 'ran', 'waited']);
  });
  it('an undone or merchant-edited change is not a cut by the assistant; a raise by the assistant is not a cut', () => {
    expect(priceHistoryOf([{ price: { before: 100, after: 120 } }], 'price')).toEqual({
      cuts: 0,
      high: 120,
    });
    expect(priceHistoryOf([], 'price')).toBeUndefined();
    expect(priceHistoryOf([{ other: { before: 1, after: 2 } }], 'price')).toBeUndefined();
  });
  it('with no change in the window the live price is the high mark', () => {
    expect(
      priceReasons({ changes: { price: 700 }, current: { price: 1000 }, history: {}, s: S })
    ).toEqual(['price_drop']);
  });
  it('a cut waits when the window read was cut at its cap (the real history may be older), a raise does not', () => {
    const cut = (next: number, windowComplete: boolean) =>
      priceReasons({
        changes: { price: next },
        current: { price: 9900 },
        history: { price: undefined },
        s: S,
        windowComplete,
      });
    expect(cut(9800, true)).toEqual([]);
    expect(cut(9800, false)).toEqual(['price_drop']);
    expect(cut(10000, false)).toEqual([]);
  });
  it('counts the compare-at price too', () => {
    expect(price(5000, 10000, 'compareAtPrice')).toEqual(['price_drop']);
  });
  it('a price set to zero always waits, with or without a drop', () => {
    expect(priceReasons({ changes: { price: 0 }, current: {}, history: {}, s: S })).toContain(
      'price_zero'
    );
    expect(price(0, 10000)).toEqual(expect.arrayContaining(['price_zero', 'price_drop']));
  });
  it('a rise, an unchanged price, a cleared compare-at and non-price fields are fine', () => {
    expect(price(12000, 10000)).toEqual([]);
    expect(
      priceReasons({
        changes: { compareAtPrice: null },
        current: { compareAtPrice: 9000 },
        history: {},
        s: S,
      })
    ).toEqual([]);
    expect(
      priceReasons({ changes: { description: 'x' }, current: { price: 1000 }, history: {}, s: S })
    ).toEqual([]);
  });
  it('a discount that sets the price waits unless it only clears the discount', () => {
    expect(
      priceReasons({
        changes: { discountType: 'percentage', discountValue: 10 },
        current: {},
        history: {},
        s: S,
      })
    ).toEqual(['derived_price']);
    expect(
      priceReasons({
        changes: { discountType: null, discountValue: null },
        current: {},
        history: {},
        s: S,
      })
    ).toEqual([]);
  });
  it('the limit is the merchant setting, not a constant', () => {
    expect(
      priceReasons({
        changes: { price: 9000 },
        current: { price: 10000 },
        history: {},
        s: { ...S, priceDropPercent: 5 },
      })
    ).toEqual(['price_drop']);
  });
});

describe('coupon rules (judged on the state the coupon will have)', () => {
  const base = {
    type: 'percentage',
    value: 10,
    isActive: true,
    expiresAt: '2030-01-01T00:00:00Z',
    usageLimit: 100,
  };
  it('a coupon inside the limits with an end date and a use limit is fine', () => {
    expect(couponReasons(base, S)).toEqual([]);
  });
  it('a percentage above the limit waits; exactly the limit does not', () => {
    expect(couponReasons({ ...base, value: 30 }, S)).toEqual([]);
    expect(couponReasons({ ...base, value: 31 }, S)).toEqual(['coupon_large']);
  });
  it('a fixed coupon above 500 pounds (in piastres) waits', () => {
    expect(couponReasons({ ...base, type: 'fixed', value: 50_000 }, S)).toEqual([]);
    expect(couponReasons({ ...base, type: 'fixed', value: 50_001 }, S)).toEqual(['coupon_large']);
  });
  it('no end date, or no use limit, waits', () => {
    expect(couponReasons({ ...base, expiresAt: null }, S)).toEqual(['coupon_open_ended']);
    expect(couponReasons({ ...base, usageLimit: null }, S)).toEqual(['coupon_open_ended']);
  });
  it('an inactive coupon costs nothing yet', () => {
    expect(couponReasons({ ...base, value: 99, expiresAt: null, isActive: false }, S)).toEqual([]);
  });
});
