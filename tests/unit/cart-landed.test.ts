/**
 * A checkout link reads the names of the skipped products AFTER the other lines are already in the cart, so a failed read must not
 * turn into "we could not add the products". A name is told only for a product the shop still shows.
 */
import { describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  storeDb: vi.fn(),
  warn: vi.fn(),
  addItems: vi.fn(),
  verify: vi.fn(),
}));
vi.mock('@api/lib/repo-factory', () => ({ storeDb: h.storeDb }));
vi.mock('@api/lib/logger', () => ({ default: { warn: h.warn } }));
vi.mock('@api/services/cart.service', () => ({ CartService: { addItems: h.addItems } }));
vi.mock('@api/lib/wa/bridge/checkout-token', () => ({ verifyCheckoutToken: h.verify }));

import { describeMissed } from '@api/lib/cart-landed';
import { redeemWaCheckout } from '@api/lib/wa/bridge/redeem';

/** A chat link with one size on sale and one switched off; `offRead` is what the lookup of the switched-off size does. */
const chatLink = (offRead: () => Promise<object[]>) => {
  h.verify.mockReturnValue({
    storeId: 's1',
    items: [
      { variantId: 'v-on', quantity: 1 },
      { variantId: 'v-off', quantity: 1 },
    ],
  });
  h.addItems.mockResolvedValue({ items: [{ productId: 'p1', variantId: 'v-on' }] });
  const engraved = {
    id: 'p2',
    name: 'Engraved',
    nameAr: null,
    audience: 'all',
    personalisation: { enabled: true, required: true, label: 'Name', maxLength: 20 },
  };
  h.storeDb.mockResolvedValue({
    productVariant: {
      findMany: async ({ where }: { where: { isActive?: boolean } }) =>
        where.isActive ? [{ id: 'v-on', productId: 'p1' }] : offRead(),
    },
    product: {
      findMany: async ({ where }: { where: { id: { in: string[] } } }) =>
        where.id.in.includes('p2') ? [engraved] : [],
    },
    cart: { findFirst: async () => null },
  });
  return redeemWaCheckout('s1', 't', 'sess');
};

describe('redeemWaCheckout with a size that is switched off', () => {
  it('names its product and does not ask for personal text', async () => {
    await expect(chatLink(async () => [{ id: 'v-off', productId: 'p2' }])).resolves.toEqual({
      redeemed: true,
      added: 1,
      unavailable: 1,
      unavailableNames: [{ name: 'Engraved', nameAr: null }],
    });
  });

  it('still answers redeemed, with the counts and no names, when the lookup fails', async () => {
    await expect(
      chatLink(async () => {
        throw new Error('database busy');
      })
    ).resolves.toEqual({ redeemed: true, added: 1, unavailable: 1 });
    expect(h.warn).toHaveBeenCalled();
  });
});

const sells = (...rows: object[]) =>
  h.storeDb.mockResolvedValue({ product: { findMany: async () => rows } });

describe('describeMissed', () => {
  it('answers nothing, and logs, when the product read fails', async () => {
    h.storeDb.mockRejectedValue(new Error('database busy'));
    await expect(describeMissed('s1', [{ productId: 'p1' }])).resolves.toEqual({});
    expect(h.warn).toHaveBeenCalled();
  });

  it('names a sold-out product the shop still shows', async () => {
    sells({ id: 'p1', name: 'Earrings', nameAr: 'حلق', audience: 'all', personalisation: null });
    await expect(describeMissed('s1', [{ productId: 'p1' }])).resolves.toEqual({
      unavailableNames: [{ name: 'Earrings', nameAr: 'حلق' }],
    });
  });

  // the agent link passes the product's own id for a line it cannot sell
  it('never asks for personal text on a product that cannot be bought', async () => {
    h.storeDb.mockResolvedValue({
      productVariant: { findMany: async () => [] },
      product: {
        findMany: async () => [
          {
            id: 'p2',
            name: 'Engraved',
            nameAr: null,
            audience: 'all',
            personalisation: { enabled: true, required: true, label: 'Name', maxLength: 20 },
          },
        ],
      },
    });
    await expect(describeMissed('s1', [], ['p2'])).resolves.toEqual({
      unavailableNames: [{ name: 'Engraved', nameAr: null }],
    });
  });

  it('names nothing for a product that is gone, or sold to wholesale buyers only', async () => {
    sells({
      id: 'w',
      name: 'Bulk',
      nameAr: null,
      audience: 'wholesale_only',
      personalisation: null,
    });
    await expect(
      describeMissed('s1', [{ productId: 'gone' }, { productId: 'w' }])
    ).resolves.toEqual({});
  });
});
