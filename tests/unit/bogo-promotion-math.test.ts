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

describe('buy one get one free: cheapest eligible units across different products', () => {
  it.each([
    { qty: 0, discount: 0 },
    { qty: 1, discount: 0 },
    { qty: 2, discount: 100 },
    { qty: 3, discount: 100 },
    { qty: 4, discount: 200 },
  ])('discounts $discount for $qty units', ({ qty, discount }) => {
    expect(promotionCartDiscount(bogo, context(qty ? [line('p1', qty, 100)] : [])).discount).toBe(
      discount
    );
  });
  it('gives the cheapest different product free, without requiring identical products', () => {
    expect(
      promotionCartDiscount(bogo, context([line('a', 1, 900), line('b', 1, 300)])).discount
    ).toBe(300);
  });
  it('selects the cheapest floor(total eligible quantity / 2) units across weighted lines', () => {
    const cart = [line('a', 2, 900), line('b', 3, 100), line('c', 2, 400)];
    expect(promotionCartDiscount(bogo, context(cart)).discount).toBe(300);
    expect(promotionCartDiscount(bogo, context([...cart].reverse())).discount).toBe(300);
    expect(
      promotionCartDiscount(
        bogo,
        context([line('a', 2, 900), line('b', 1, 100), line('c', 3, 400)])
      ).discount
    ).toBe(900);
  });
  it('uses product/category union scope without counting a matching line twice or counting unrelated units', () => {
    const promo = { ...bogo, scopeProductIds: ['a'], scopeCategoryIds: ['sale'] };
    expect(
      promotionCartDiscount(
        promo,
        context([line('a', 1, 900, ['sale']), line('b', 1, 300, ['sale']), line('outside', 100, 1)])
      ).discount
    ).toBe(300);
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
      expect(promotionCartDiscount({ ...bogo, ...gate }, { ...cart, isFirstOrder: false })).toEqual(
        { eligible: false, discount: 0 }
      );
    }
  });
  it('counts zero-price eligible units among the cheapest units', () => {
    expect(
      promotionCartDiscount(bogo, context([line('free', 1, 0), line('paid', 1, 900)])).discount
    ).toBe(0);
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
      promotionCartDiscount(bogo, context([line('a', 1, Number.MAX_SAFE_INTEGER), line('b', 1, 1)]))
        .discount
    ).toBe(0);
    expect(
      promotionCartDiscount(bogo, context([line('a', Number.MAX_SAFE_INTEGER, 0), line('b', 1, 1)]))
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
