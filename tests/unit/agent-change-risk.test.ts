/**
 * Ruling AGENT-MERCHANT-RULE-1: the risk rules that make an assistant's change wait for the merchant. Pure rules, each on and off at its edge.
 */
import { describe, it, expect } from 'vitest';
import { couponReasons, priceReasons } from '@api/mcp/agent-change/risk';
import { AGENT_APPROVAL_DEFAULTS as S } from '@api/mcp/agent-change/settings';

const price = (
  next: number,
  base: number,
  current = base,
  key: 'price' | 'compareAtPrice' = 'price'
) =>
  priceReasons({
    changes: { [key]: next },
    current: { [key]: current },
    baseline: { [key]: base },
    s: S,
  });

describe('price rules', () => {
  it('a drop of exactly the limit is allowed, one piastre more is not', () => {
    expect(price(8000, 10000)).toEqual([]); // 20.00 percent
    expect(price(7999, 10000)).toEqual(['price_drop']);
  });
  it('is measured against the value at the START of the window, so small cuts add up', () => {
    // 10000 -> 9000 -> 8100 -> 7300: each step is about 10 percent of the current value, the last is 27 percent of the start
    expect(price(9000, 10000, 10000)).toEqual([]);
    expect(price(8100, 10000, 9000)).toEqual([]);
    expect(price(7300, 10000, 8100)).toEqual(['price_drop']);
  });
  it('is measured from the HIGHER of the window start and the live price', () => {
    // the window started at 1000, the merchant later raised it to 10000; a cut to 7000 is 30 percent of what it is now
    expect(price(7000, 1000, 10000)).toEqual(['price_drop']);
    // a stepped series from the live price: each step looks small against the last, but the live price is the high mark
    expect(price(9500, 10000, 10000)).toEqual([]);
    expect(price(9000, 9500, 10000)).toEqual([]); // 10 percent from 10000
    expect(price(7900, 9000, 10000)).toEqual(['price_drop']); // 21 percent from 10000, only 12 from 9000
  });
  it('with no change in the window the baseline is the current value', () => {
    expect(
      priceReasons({ changes: { price: 700 }, current: { price: 1000 }, baseline: {}, s: S })
    ).toEqual(['price_drop']);
  });
  it('a cut waits when the window read was cut at its cap (the real baseline may be older), a raise does not', () => {
    const cut = (next: number, windowComplete: boolean) =>
      priceReasons({
        changes: { price: next },
        current: { price: 9900 },
        baseline: { price: 9900 },
        s: S,
        windowComplete,
      });
    expect(cut(9800, true)).toEqual([]);
    expect(cut(9800, false)).toEqual(['price_drop']);
    expect(cut(10000, false)).toEqual([]);
  });
  it('counts the compare-at price too', () => {
    expect(price(5000, 10000, 10000, 'compareAtPrice')).toEqual(['price_drop']);
  });
  it('a price set to zero always waits, with or without a drop', () => {
    expect(priceReasons({ changes: { price: 0 }, current: {}, baseline: {}, s: S })).toContain(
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
        baseline: {},
        s: S,
      })
    ).toEqual([]);
    expect(
      priceReasons({ changes: { description: 'x' }, current: { price: 1000 }, baseline: {}, s: S })
    ).toEqual([]);
  });
  it('a discount that sets the price waits unless it only clears the discount', () => {
    expect(
      priceReasons({
        changes: { discountType: 'percentage', discountValue: 10 },
        current: {},
        baseline: {},
        s: S,
      })
    ).toEqual(['derived_price']);
    expect(
      priceReasons({
        changes: { discountType: null, discountValue: null },
        current: {},
        baseline: {},
        s: S,
      })
    ).toEqual([]);
  });
  it('the limit is the merchant setting, not a constant', () => {
    expect(
      priceReasons({
        changes: { price: 9000 },
        current: { price: 10000 },
        baseline: {},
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
