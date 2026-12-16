/**
 * Ruling AGENT-MERCHANT-RULE-1: the risk rules that make an assistant's change wait for the merchant. Pure rules, each on and off at its edge.
 */
import { describe, it, expect } from 'vitest';
import { couponReasons, priceReasons, referencePriceOf } from '@api/mcp/agent-change/risk';
import { AGENT_APPROVAL_DEFAULTS as S } from '@api/mcp/agent-change/settings';

const price = (
  next: number,
  current: number,
  key: 'price' | 'compareAtPrice' = 'price',
  reference?: number
) =>
  priceReasons({
    changes: { [key]: next },
    current: { [key]: current },
    reference: { [key]: reference },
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
      reference: { price: referencePriceOf(rows, 'price', live) },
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
  // the reference is the price the MERCHANT last set by hand in the window (or the window-start price); the assistant never moves it
  it('(e) a small single cut stays instant', () => {
    expect(play(100, [['a', 95]])).toEqual(['ran']);
    expect(play(100, [['a', 80]])).toEqual(['ran']); // exactly the limit
    expect(play(100, [['a', 79]])).toEqual(['waited']);
  });
  it('(a) stepped assistant cuts from the start price cross the line and wait', () => {
    expect(
      play(100, [
        ['a', 90],
        ['a', 85],
        ['a', 79],
      ])
    ).toEqual(['ran', 'ran', 'waited']);
    const out = play(
      10000,
      Array.from({ length: 12 }, (_, i) => ['a', 10000 - (i + 1) * 300] as ['a', number])
    );
    expect(out.slice(0, 6).every(o => o === 'ran')).toBe(true); // down to 8200
    expect(out.slice(6)).not.toContain('ran'); // 7900 and below is under 80 percent of the start
  });
  it('(b) the merchant raises to 200 mid-window, then assistant steps 170, 145 wait once below 200 x (1 - t)', () => {
    expect(
      play(100, [
        ['m', 200],
        ['a', 170],
        ['a', 145],
      ])
    ).toEqual(['merchant', 'ran', 'waited']); // 170 >= 160 runs, 145 < 160 waits
    // the same after the assistant already acted before the raise
    expect(
      play(100, [
        ['a', 95],
        ['m', 200],
        ['a', 170],
        ['a', 145],
      ])
    ).toEqual(['ran', 'merchant', 'ran', 'waited']);
  });
  it('(c) the assistant raises 100 -> 1000, the merchant corrects to 100, the assistant cuts to 50: waits', () => {
    expect(
      play(100, [
        ['a', 1000],
        ['m', 100],
        ['a', 50],
      ])
    ).toEqual(['ran', 'merchant', 'waited']);
    // the merchant's last hand-set price is the reference, not the window start: they set 150, so 100 is a 33 percent cut
    expect(
      play(100, [
        ['a', 1000],
        ['m', 150],
        ['a', 100],
      ])
    ).toEqual(['ran', 'merchant', 'waited']);
  });
  it('(d) the assistant raises 100 -> 1000, then cuts to 900: instant (still above the merchant price of 100)', () => {
    expect(
      play(100, [
        ['a', 1000],
        ['a', 900],
      ])
    ).toEqual(['ran', 'ran']);
  });
  it('the reference: window start, last merchant edit between or after the assistant, live price with no change', () => {
    expect(referencePriceOf([], 'price', 70)).toBe(70);
    expect(referencePriceOf([{ price: { before: 100, after: 90 } }], 'price', 90)).toBe(100);
    expect(referencePriceOf([{ price: { before: 100, after: 1000 } }], 'price', 1000)).toBe(100);
    expect(referencePriceOf([{ price: { before: 100, after: 1000 } }], 'price', 100)).toBe(100); // merchant corrected
    expect(
      referencePriceOf(
        [{ price: { before: 100, after: 95 } }, { price: { before: 200, after: 170 } }],
        'price',
        170
      )
    ).toBe(200); // merchant set 200 between the two
    expect(referencePriceOf([{ other: { before: 1, after: 2 } }], 'price', 50)).toBe(50);
  });
  it('with no change in the window the live price is the reference', () => {
    expect(
      priceReasons({ changes: { price: 700 }, current: { price: 1000 }, reference: {}, s: S })
    ).toEqual(['price_drop']);
  });
  it('a cut waits when the window read was cut at its cap (the real history may be older), a raise does not', () => {
    const cut = (next: number, windowComplete: boolean) =>
      priceReasons({
        changes: { price: next },
        current: { price: 9900 },
        reference: { price: undefined },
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
    expect(priceReasons({ changes: { price: 0 }, current: {}, reference: {}, s: S })).toContain(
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
        reference: {},
        s: S,
      })
    ).toEqual([]);
    expect(
      priceReasons({ changes: { description: 'x' }, current: { price: 1000 }, reference: {}, s: S })
    ).toEqual([]);
  });
  it('a discount that sets the price waits unless it only clears the discount', () => {
    expect(
      priceReasons({
        changes: { discountType: 'percentage', discountValue: 10 },
        current: {},
        reference: {},
        s: S,
      })
    ).toEqual(['derived_price']);
    expect(
      priceReasons({
        changes: { discountType: null, discountValue: null },
        current: {},
        reference: {},
        s: S,
      })
    ).toEqual([]);
  });
  it('the limit is the merchant setting, not a constant', () => {
    expect(
      priceReasons({
        changes: { price: 9000 },
        current: { price: 10000 },
        reference: {},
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
