import { describe, expect, it } from 'vitest';
import { sizeRefund, handRefundRefusal } from '../../apps/api/src/lib/refund-sizing';

// REFUND-LIKE-SHOPIFY-1221: the server decides the refund figure; a client number is only a request. Integer piastres.
const base = { goods: 15000, hasLines: true, shippingLeft: 2000, refundable: 25650 };

describe('sizeRefund (REFUND-LIKE-SHOPIFY-1221)', () => {
  it('lines at their own value with no delivery fee keep the unchanged return path', () => {
    const s = sizeRefund(base);
    expect(s).toMatchObject({ final: 15000, shipping: 0, clamped: false, linesAtFullValue: true });
  });
  it('a typed amount can lower the refund to any figure', () => {
    const s = sizeRefund({ ...base, amount: 4321 });
    expect(s).toMatchObject({ final: 4321, requested: 4321, clamped: false });
    expect(s.linesAtFullValue).toBe(false);
  });
  it('a typed amount above what is refundable is clamped for a card refund', () => {
    const s = sizeRefund({ ...base, amount: 999_999 });
    expect(s).toMatchObject({ final: 25650, requested: 999_999, clamped: true });
  });
  it('a refund with no lines (goodwill) is sized by the amount alone', () => {
    const s = sizeRefund({ ...base, goods: 0, hasLines: false, amount: 5000 });
    expect(s).toMatchObject({ final: 5000, shipping: 0, linesAtFullValue: false });
  });
  it('full shipping adds what is left of the delivery fee and leaves the lines path', () => {
    const s = sizeRefund({ ...base, shipping: { mode: 'full' } });
    expect(s).toMatchObject({ final: 17000, shipping: 2000, linesAtFullValue: false });
  });
  it('a typed shipping above what is left is clamped to what is left', () => {
    const s = sizeRefund({ ...base, shipping: { mode: 'amount', amount: 9000 } });
    expect(s.shipping).toBe(2000);
  });
  it('no shipping left means no shipping part', () => {
    const s = sizeRefund({ ...base, shippingLeft: 0, shipping: { mode: 'full' } });
    expect(s.shipping).toBe(0);
  });
  it('the shipping part never exceeds a lowered total', () => {
    const s = sizeRefund({ ...base, shipping: { mode: 'full' }, amount: 1500 });
    expect(s).toMatchObject({ final: 1500, shipping: 1500 });
  });
  it('nothing refundable gives 0', () => {
    expect(sizeRefund({ ...base, refundable: 0 }).final).toBe(0);
    expect(sizeRefund({ ...base, refundable: 0 }).linesAtFullValue).toBe(false);
  });
  it('a non-integer or negative request counts as nothing (never trusted)', () => {
    expect(sizeRefund({ ...base, amount: 12.5 }).final).toBe(0);
    expect(sizeRefund({ ...base, amount: -5 }).final).toBe(0);
  });
});

describe('handRefundRefusal (REFUND-AMOUNT-CONFIRM-1223)', () => {
  const hand = {
    final: 9000,
    shipping: 0,
    hasLines: true,
    estimate: 9000,
    refundable: 20000,
    shippingLeft: 2000,
  };
  it('lets the due figure through and refuses one below it', () => {
    expect(handRefundRefusal(hand)).toBeNull();
    expect(handRefundRefusal({ ...hand, final: 4500, amount: 4500 })).toEqual({
      code: 'REFUND_BELOW_DUE',
      figure: 9000,
    });
  });
  it('caps what is due at what is still refundable beside the delivery fee', () => {
    expect(
      handRefundRefusal({ ...hand, final: 5000, shipping: 2000, refundable: 5000 })
    ).toBeNull();
  });
  it('names the cap for a typed figure above it', () => {
    expect(handRefundRefusal({ ...hand, amount: 30000 })).toEqual({
      code: 'REFUND_ABOVE_CAP',
      figure: 20000,
    });
    expect(handRefundRefusal({ ...hand, typedShipping: 2500 })).toEqual({
      code: 'REFUND_ABOVE_CAP',
      figure: 2000,
    });
  });
});
