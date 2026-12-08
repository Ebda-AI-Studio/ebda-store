// @vitest-environment jsdom
/**
 * B2 (review of #938): the "added" toast links to the cart while the add may still be in flight. A plain link leaves the page
 * at once, which can cancel the add (the item is missing from the cart, no error) or, with an empty server cart, let the cart page
 * send the local copy on top of the add that lands too (a doubled quantity). The real toast is rendered here: the cart link must
 * wait for THIS add to settle, go only when the server accepted it, and never be a plain link.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render, act, cleanup, screen, fireEvent } from '@testing-library/react';

const h = vi.hoisted(() => ({
  addToCart: vi.fn(),
  getCart: vi.fn(),
  goTo: vi.fn(),
  events: [] as string[],
}));

vi.mock('@/lib/navigate', () => ({
  goTo: (href: string) => {
    h.events.push(`go ${href}`);
    h.goTo(href);
  },
}));
vi.mock('@/lib/api', () => ({
  api: { getCart: h.getCart, addToCart: h.addToCart, syncCart: vi.fn() },
}));
vi.mock('./LanguageContext', () => ({
  useLanguage: () => ({ t: (_en: string, ar: string) => ar, language: 'ar' }),
}));
vi.mock('./StoreContext', () => ({ useStore: () => ({ store: { id: 'store-1' } }) }));

import { ToastProvider } from '@ebda/ui';
import { CartProvider, useCart } from './CartContext';

let cart: ReturnType<typeof useCart>;
function Grab() {
  cart = useCart();
  return null;
}
const ring = { id: 'p1', name: 'Ring', nameAr: 'خاتم', price: 485000, slug: 'ring' };
const LINK = 'كمّل الشراء';

beforeEach(() => {
  vi.clearAllMocks();
  h.events.length = 0;
  window.history.pushState({}, '', '/products/ring');
  h.getCart.mockResolvedValue({ success: true, data: { cart: { items: [], bundles: [] } } });
});
afterEach(cleanup);

async function mount() {
  render(
    <ToastProvider>
      <CartProvider>
        <Grab />
      </CartProvider>
    </ToastProvider>
  );
  await act(async () => {});
}

describe('the cart link of the "added" toast waits for the add', () => {
  it('is not a plain link (a plain link leaves the page before the add is settled)', async () => {
    h.addToCart.mockReturnValue(new Promise(() => {}));
    await mount();
    act(() => {
      void cart.addItem(ring, 1);
    });
    expect(screen.queryByRole('link', { name: LINK })).toBeNull();
    expect(screen.getByRole('button', { name: LINK })).toBeTruthy();
  });

  it('slow add, tapped at once: no navigation until the server answers, then exactly one, after the add', async () => {
    let answer!: (v: unknown) => void;
    h.addToCart.mockImplementation(
      () =>
        new Promise(r => {
          answer = v => {
            h.events.push('add answered');
            r(v);
          };
        })
    );
    await mount();
    act(() => {
      void cart.addItem(ring, 1);
    });
    fireEvent.click(screen.getByRole('button', { name: LINK }));
    await act(async () => {});
    expect(h.goTo).not.toHaveBeenCalled();
    await act(async () => {
      answer({ success: true, data: { cart: { items: [], bundles: [] } } });
    });
    expect(h.goTo).toHaveBeenCalledTimes(1);
    expect(h.goTo).toHaveBeenCalledWith('/cart');
    expect(h.events).toEqual(['add answered', 'go /cart']);
    expect(h.addToCart).toHaveBeenCalledTimes(1); // one add, never sent again
  });

  it('the server cart is not empty either: same order, same single add', async () => {
    const other = {
      id: 'ci9',
      productId: 'p9',
      quantity: 1,
      variantId: null,
      product: { id: 'p9', name: 'Other', slug: 'other', price: 100, images: [] },
    };
    h.getCart.mockResolvedValue({ success: true, data: { cart: { items: [other], bundles: [] } } });
    let answer!: (v: unknown) => void;
    h.addToCart.mockImplementation(() => new Promise(r => (answer = r)));
    await mount();
    act(() => {
      void cart.addItem(ring, 1);
    });
    fireEvent.click(screen.getByRole('button', { name: LINK }));
    await act(async () => {
      answer({ success: true, data: { cart: { items: [other], bundles: [] } } });
    });
    expect(h.goTo).toHaveBeenCalledTimes(1);
    expect(h.addToCart).toHaveBeenCalledTimes(1);
  });

  it('a refused add never navigates: the shopper stays and sees the error', async () => {
    let answer!: (v: unknown) => void;
    h.addToCart.mockImplementation(() => new Promise(r => (answer = r)));
    await mount();
    act(() => {
      void cart.addItem(ring, 1);
    });
    fireEvent.click(screen.getByRole('button', { name: LINK }));
    await act(async () => {
      answer({ success: false, error: { code: 'OUT_OF_STOCK', message: 'no' } });
    });
    expect(h.goTo).not.toHaveBeenCalled();
  });
});
