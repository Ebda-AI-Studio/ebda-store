import { describe, expect, it } from 'vitest';
import {
  couponCartDiscount,
  promotionCartDiscount,
  type CartItemForTargeting,
} from '../../packages/shared/src/commerce/coupon-math';
type PromotionDiscountInput = Parameters<typeof promotionCartDiscount>[0];

const bogo: PromotionDiscountInput = {
  type: 'fixed',
  value: 0,
  maxDiscount: null,
  buyOneGetOneFree: true,
  customerGroupId: null,
  firstOrderOnly: false,
  minOrderAmount: null,
  minQuantity: null,
  scopeProductIds: [],
  scopeCategoryIds: [],
};
const line = (
  productId: string,
  quantity: number,
  unit: number,
  categoryIds: string[] = []
): CartItemForTargeting => ({ productId, quantity, lineTotal: quantity * unit, categoryIds });
const context = (cartItems: CartItemForTargeting[]) => ({
  customerGroupId: null,
  isFirstOrder: true,
  cartItems,
});

describe('buy one get one free: the cheapest units of the SAME product', () => {
  it.each([
    { qty: 0, discount: 0 },
    { qty: 1, discount: 0 },
    { qty: 2, discount: 100 },
    { qty: 3, discount: 100 },
    { qty: 4, discount: 200 },
  ])('discounts $discount for $qty units of one product', ({ qty, discount }) => {
    expect(promotionCartDiscount(bogo, context(qty ? [line('p1', qty, 100)] : [])).discount).toBe(
      discount
    );
  });
  it('pairs across products only when the promotion allows mixing', () => {
    const mixed = { ...bogo, buyOneGetOneMixProducts: true };
    const cart = context([line('hoodie', 1, 20000), line('cap', 1, 10000)]);
    // the switch on is the older behaviour: the cheapest eligible unit is free
    expect(promotionCartDiscount(mixed, cart).discount).toBe(10000);
    expect(promotionCartDiscount(mixed, cart).freeQuantities).toEqual([0, 1]);
    // and the same cart under the default pairs nothing
    expect(promotionCartDiscount(bogo, cart).discount).toBe(0);
    // a mixed pool still frees the cheapest units overall
    expect(
      promotionCartDiscount(mixed, context([line('a', 2, 900), line('b', 3, 100)])).discount
    ).toBe(200);
  });
  it('gives nothing for one hoodie and one cap: the pair must be the same product', () => {
    expect(
      promotionCartDiscount(bogo, context([line('hoodie', 1, 20000), line('cap', 1, 10000)]))
        .discount
    ).toBe(0);
  });
  it('pairs within each product, so a pair of one product frees nothing of another', () => {
    // two caps pair and the cheaper cap is free; the single hoodie has no partner
    expect(
      promotionCartDiscount(bogo, context([line('hoodie', 1, 20000), line('cap', 2, 10000)]))
        .discount
    ).toBe(10000);
  });
  it('takes the cheapest units of each product, in any cart order', () => {
    const cart = [line('a', 2, 900), line('b', 3, 100), line('c', 2, 400)];
    // a: 1 free at 900, b: 1 free at 100, c: 1 free at 400
    expect(promotionCartDiscount(bogo, context(cart)).discount).toBe(1400);
    expect(promotionCartDiscount(bogo, context([...cart].reverse())).discount).toBe(1400);
    // b now has one unit, so it pairs with nothing
    expect(
      promotionCartDiscount(
        bogo,
        context([line('a', 2, 900), line('b', 1, 100), line('c', 3, 400)])
      ).discount
    ).toBe(1300);
  });
  it('pairs two lines of the same product and frees the cheaper line', () => {
    const cart = [line('a', 1, 900), line('a', 1, 100)];
    const result = promotionCartDiscount(bogo, context(cart));
    expect(result.discount).toBe(100);
    // the second line is the one given away
    expect(result.freeQuantities).toEqual([0, 1]);
  });
  it('names the units it gave away, one entry per cart line', () => {
    expect(promotionCartDiscount(bogo, context([line('a', 2, 100)])).freeQuantities).toEqual([1]);
    expect(
      promotionCartDiscount(bogo, context([line('a', 4, 100), line('b', 2, 50)])).freeQuantities
    ).toEqual([2, 1]);
    expect(
      promotionCartDiscount(bogo, context([line('a', 1, 100), line('b', 1, 50)])).freeQuantities
    ).toEqual([0, 0]);
  });
  it('uses product/category union scope without counting a matching line twice or counting unrelated units', () => {
    const promo = { ...bogo, scopeProductIds: ['a'], scopeCategoryIds: ['sale'] };
    // a (by id) and b (by category) are in scope, outside is not: only a has a pair, so only a is free
    expect(
      promotionCartDiscount(
        promo,
        context([line('a', 2, 900, ['sale']), line('b', 1, 300, ['sale']), line('outside', 100, 1)])
      ).discount
    ).toBe(900);
    expect(
      promotionCartDiscount(promo, context([line('a', 1, 900), line('outside', 100, 1)])).discount
    ).toBe(0);
  });
  it('retains group, first-order and scoped amount/quantity gates', () => {
    const cart = context([line('a', 2, 100)]);
    for (const gate of [
      { customerGroupId: 'vip' },
      { firstOrderOnly: true },
      { minOrderAmount: 201 },
      { minQuantity: 3 },
    ]) {
      expect(
        promotionCartDiscount({ ...bogo, ...gate }, { ...cart, isFirstOrder: false })
      ).toMatchObject({ eligible: false, discount: 0 });
    }
  });
  it('counts zero-price eligible units among the cheapest units of their product', () => {
    // two units of one product, the free one at zero: the pair frees the zero unit, so no money
    expect(
      promotionCartDiscount(bogo, context([line('p', 1, 0), line('p', 1, 900)])).discount
    ).toBe(0);
    // and a zero unit pairs with nothing when it is the only unit of its product
    expect(
      promotionCartDiscount(bogo, context([line('free', 1, 0), line('paid', 2, 900)])).discount
    ).toBe(900);
  });
  it('handles huge quantities using weighted line counts rather than unit expansion', () => {
    expect(promotionCartDiscount(bogo, context([line('a', 2_000_000_000, 1)])).discount).toBe(
      1_000_000_000
    );
  });
  it.each([
    { quantity: 0, lineTotal: 100 },
    { quantity: -1, lineTotal: 100 },
    { quantity: 1.5, lineTotal: 150 },
    { quantity: 2, lineTotal: 101 },
    { quantity: 2, lineTotal: -100 },
    { quantity: 2, lineTotal: NaN },
    { quantity: Infinity, lineTotal: 100 },
    { quantity: 2, lineTotal: Number.MAX_SAFE_INTEGER + 1 },
  ])('fails closed on malformed line values: %j', values => {
    expect(
      promotionCartDiscount(bogo, context([{ ...line('p', 2, 100), ...values }])).discount
    ).toBe(0);
  });
  it('fails closed on unsafe aggregate money/quantity totals', () => {
    expect(
      promotionCartDiscount(bogo, context([line('a', 1, Number.MAX_SAFE_INTEGER), line('a', 1, 1)]))
        .discount
    ).toBe(0);
    expect(
      promotionCartDiscount(bogo, context([line('a', Number.MAX_SAFE_INTEGER, 0), line('a', 1, 1)]))
        .discount
    ).toBe(0);
  });
  it('requires the rollout-safe fixed-zero representation', () => {
    expect(
      promotionCartDiscount({ ...bogo, value: 100 }, context([line('a', 2, 100)])).discount
    ).toBe(0);
    expect(
      promotionCartDiscount({ ...bogo, type: 'percentage' }, context([line('a', 2, 100)])).discount
    ).toBe(0);
  });
  it.each([0, 50, 500, -1, NaN, Infinity, 1.5])(
    'rejects non-null BOGO caps instead of partly freeing a unit: %s',
    maxDiscount => {
      expect(
        promotionCartDiscount({ ...bogo, maxDiscount }, context([line('a', 2, 100)])).discount
      ).toBe(0);
    }
  );
  it('keeps legacy fixed/percentage/free-shipping promotion math identical and does not turn coupons into BOGO', () => {
    const cart = context([line('a', 2, 101)]);
    for (const type of ['fixed', 'percentage', 'free_shipping'] as const) {
      const ordinary = { ...bogo, type, buyOneGetOneFree: false, value: 25 };
      expect(promotionCartDiscount(ordinary, cart)).toEqual(couponCartDiscount(ordinary, cart));
    }
    expect(couponCartDiscount(bogo, cart).discount).toBe(0);
  });
});
