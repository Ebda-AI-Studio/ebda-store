// @vitest-environment jsdom
/**
 * A line that has just been added is drawn from this browser's copy until the server answers. It must already carry the
 * chosen options (colour, size, length): without them a shopper who opens the cart in that time reads the bare product.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { cartRemovalToast } from '../app/cart/cart-removal';

const api = vi.hoisted(() => ({
  getCart: vi.fn(),
  addToCart: vi.fn(),
  syncCart: vi.fn(),
}));
vi.mock('@/lib/api', () => ({ api }));
vi.mock('@ebda/ui', () => {
  const toast = {
    addToast: vi.fn(() => 't'),
    replaceToast: vi.fn(() => 't'),
    updateToast: vi.fn(),
    error: vi.fn(),
  };
  return { useToast: () => toast };
});
vi.mock('./LanguageContext', () => ({
  useLanguage: () => ({ t: (en: string) => en, language: 'en' }),
}));
vi.mock('./StoreContext', () => ({ useStore: () => ({ store: { id: 'store-1' } }) }));

import { CartProvider, useCart } from './CartContext';

let ctx!: ReturnType<typeof useCart>;
function Grab() {
  ctx = useCart();
  return null;
}
const abaya = {
  id: 'p1',
  name: 'Abaya',
  price: 5000,
  slug: 'abaya',
  variantId: 'v1',
  variantTitle: 'Black / M / 54',
  variantTitleAr: 'أسود / M / 54',
};

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe('a line whose add has no answer yet', () => {
  it('shows the chosen options, on this page and on the next one', async () => {
    api.getCart.mockResolvedValue({ success: true, data: { cart: { items: [], bundles: [] } } });
    api.addToCart.mockReturnValue(new Promise(() => {}));
    const first = render(
      <CartProvider>
        <Grab />
      </CartProvider>
    );
    await act(async () => {});
    await act(async () => {
      void ctx.addItem(abaya);
    });
    expect(ctx.items[0]).toMatchObject({
      variantTitle: 'Black / M / 54',
      variantTitleAr: 'أسود / M / 54',
    });

    first.unmount();
    render(
      <CartProvider>
        <Grab />
      </CartProvider>
    );
    await act(async () => {});
    expect(ctx.items[0]).toMatchObject({ variantTitle: 'Black / M / 54' });
  });
});

describe('Undo after removing a line', () => {
  it('adds it back with its options', () => {
    const addItem = vi.fn(async () => true);
    cartRemovalToast(
      { ...abaya, productId: 'p1', quantity: 1 },
      { isRtl: false, t: en => en, addItem }
    ).action.onClick();
    expect(addItem).toHaveBeenCalledWith(
      expect.objectContaining({
        variantTitle: 'Black / M / 54',
        variantTitleAr: 'أسود / M / 54',
      }),
      1
    );
  });
});
