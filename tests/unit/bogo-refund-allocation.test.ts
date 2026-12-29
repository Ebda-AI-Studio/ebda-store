/**
 * Buy one get one refunds: the shopper pays for what they KEEP (owner decision 2026-12-29).
 *
 * The order records which units the offer gave away (`freeQuantity` per line), and a return refunds what the shopper
 * paid minus what they would pay for the units they keep, with the offer recalculated on those units. Both directions
 * of the case the owner approved, plus the three-unit case, plus the mixed-product offer whose pairing mode is derived
 * from the record, plus the control that a percentage discount keeps its pro-rata spread.
 */
import { describe, it, expect } from 'vitest';
import { allocatePartialReturn } from '@api/services/accounting/posting/partial-return-allocation';

type Line = {
  id: string;
  productId: string;
  quantity: number;
  price: number;
  priceSource: string | null;
  freeQuantity: number;
  bundleGroupId?: string | null;
};

const line = (
  id: string,
  productId: string,
  price: number,
  quantity = 1,
  freeQuantity = 0
): Line => ({
  id,
  productId,
  quantity,
  price,
  priceSource: null,
  freeQuantity,
});

/** Two units of ONE product at 200 and 100 with the 100 free: gross 300, discount 100, paid 200. */
const PAIR: Line[] = [line('paid', 'p1', 200), line('free', 'p1', 100, 1, 1)];

/** Three units at 100 with one free: gross 300, discount 100, paid 200. */
const TRIPLE: Line[] = [line('three', 'p1', 100, 3, 1)];

function refund(
  lines: Line[],
  requested: Array<{ orderItemId: string; quantity: number }>,
  prev: Array<[string, number]> = []
) {
  const subtotal = lines.reduce((sum, l) => sum + l.price * l.quantity, 0);
  const discount = lines.reduce((sum, l) => sum + l.freeQuantity * l.price, 0);
  return allocatePartialReturn({
    subtotal,
    discount,
    tax: 0,
    lines,
    prevQty: new Map(prev),
    requested,
  });
}

describe('a buy one get one order refunds what the shopper paid minus what they keep', () => {
  it('200/100 with the 100 free: returning the paid unit refunds 100, keeping the 100 unit', () => {
    expect(refund(PAIR, [{ orderItemId: 'paid', quantity: 1 }]).cashCredit).toBe(100);
  });

  it('200/100 with the 100 free: returning the free unit refunds nothing, keeping the 200 unit', () => {
    expect(refund(PAIR, [{ orderItemId: 'free', quantity: 1 }]).cashCredit).toBe(0);
  });

  it('200/100 with the 100 free: returning both refunds the 200 they paid', () => {
    const both = refund(PAIR, [
      { orderItemId: 'paid', quantity: 1 },
      { orderItemId: 'free', quantity: 1 },
    ]);
    expect(both.cashCredit).toBe(200);
  });

  it('three at 100 with one free: keep two refunds 100, keep one refunds 100 in total, keep none 200', () => {
    // return one of three: the two they keep still pair, so they would pay 100 of the 200
    expect(refund(TRIPLE, [{ orderItemId: 'three', quantity: 1 }]).cashCredit).toBe(100);
    // a second unit goes back: the single unit they keep has no pair, so the running refund stays at 100
    expect(refund(TRIPLE, [{ orderItemId: 'three', quantity: 1 }], [['three', 1]]).cashCredit).toBe(
      0
    );
    // and the last one releases the rest: 200 in total
    expect(refund(TRIPLE, [{ orderItemId: 'three', quantity: 1 }], [['three', 2]]).cashCredit).toBe(
      100
    );
  });

  it('derives a mixed-product offer from the record and refunds the pair the same way', () => {
    // one hoodie at 200 and one cap at 100, the cap free: the record can only be a mixed-product pairing
    const mixed: Line[] = [line('hoodie', 'h1', 200), line('cap', 'c1', 100, 1, 1)];
    // keep the cap: they would pay 100 of the 200
    expect(refund(mixed, [{ orderItemId: 'hoodie', quantity: 1 }]).cashCredit).toBe(100);
    // keep the hoodie: they would pay 200, so nothing comes back
    expect(refund(mixed, [{ orderItemId: 'cap', quantity: 1 }]).cashCredit).toBe(0);
  });

  describe('the recomputation uses the pool that priced the order', () => {
    /** hoodie 200 + cap 100 + tie 100, mixed pairing, the cap free; the last line is priced outside the pool. */
    const order = (extra: {
      id: string;
      price: number;
      priceSource?: string | null;
      bundleGroupId?: string | null;
    }): Line[] => [
      line('hoodie', 'h1', 200),
      line('cap', 'c1', 100, 1, 1),
      line('tie', 't1', 100),
      { ...line(extra.id, 'x1', extra.price), ...extra },
    ];
    const alloc = (lines: Line[], requested: Array<{ orderItemId: string; quantity: number }>) => {
      const subtotal = lines.reduce((sum, l) => sum + l.price * l.quantity, 0);
      const discount = lines.reduce((sum, l) => sum + l.freeQuantity * l.price, 0);
      return allocatePartialReturn({
        subtotal,
        discount,
        tax: 0,
        lines,
        prevQty: new Map(),
        requested,
      });
    };

    it('a tier-priced line beside the pair changes nothing: return the tie, keep the pair, 100 back', () => {
      expect(
        alloc(order({ id: 'tier', price: 50, priceSource: 'tier' }), [
          { orderItemId: 'tie', quantity: 1 },
        ]).cashCredit
      ).toBe(100);
      expect(
        alloc(order({ id: 'x', price: 0 }).slice(0, 3), [{ orderItemId: 'tie', quantity: 1 }])
          .cashCredit
      ).toBe(100);
    });

    it('a bundle line does not widen the pool either', () => {
      expect(
        alloc(order({ id: 'bundle', price: 50, bundleGroupId: 'bg1' }), [
          { orderItemId: 'tie', quantity: 1 },
        ]).cashCredit
      ).toBe(100);
    });

    it('falls back to the pro-rata spread when the record matches neither pairing mode', () => {
      const lines: Line[] = [line('a', 'p1', 200), line('b', 'p1', 100, 1, 1)];
      const result = allocatePartialReturn({
        subtotal: 300,
        discount: 100,
        bogoDiscount: 40,
        tax: 0,
        lines,
        prevQty: new Map(),
        requested: [{ orderItemId: 'b', quantity: 1 }],
      });
      expect(result.cashCredit).toBeGreaterThan(0);
    });
  });

  it('leaves a percentage discount on its pro-rata spread', () => {
    // no free units recorded: 10% off a 300 order (30), so the returned 100 line carries a 10 share back
    const plain: Line[] = [line('a', 'p1', 200), line('b', 'p1', 100)];
    const alloc = allocatePartialReturn({
      subtotal: 300,
      discount: 30,
      tax: 0,
      lines: plain,
      prevQty: new Map(),
      requested: [{ orderItemId: 'b', quantity: 1 }],
    });
    expect(alloc.cashCredit).toBe(90);
  });
});
