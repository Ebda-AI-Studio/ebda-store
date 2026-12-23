import { describe, expect, it } from 'vitest';
import { lineCannotBeSold } from '../../apps/api/src/lib/cart-line-sellable';

type SellableLine = Parameters<typeof lineCannotBeSold>[0];

const ok: SellableLine = {
  variantId: 'v1',
  variant: { isActive: true },
  product: { status: 'active', deletedAt: null, audience: 'public', _count: { variants: 2 } },
};
const product = (p: Partial<SellableLine['product']>): SellableLine => ({
  ...ok,
  product: { ...ok.product, ...p },
});

describe('lineCannotBeSold', () => {
  it.each([
    ['a live size', ok, false, false],
    ['a switched-off size', { ...ok, variant: { isActive: false } }, false, true],
    ['a draft product', product({ status: 'draft' }), false, true],
    ['a deleted product', product({ deletedAt: new Date() }), false, true],
    ['a wholesale piece, ordinary shopper', product({ audience: 'wholesale_only' }), false, true],
    ['a wholesale piece, member', product({ audience: 'wholesale_only' }), true, false],
    ['an unknown audience', product({ audience: 'staff' }), true, true],
    ['no size on a sized product', { ...ok, variantId: null, variant: null }, false, true],
    [
      'a plain product',
      { variantId: null, variant: null, product: { status: 'active' } },
      false,
      false,
    ],
  ] as const)('%s', (_name, line, member, refused) => {
    expect(lineCannotBeSold(line as SellableLine, member)).toBe(refused);
  });
});
