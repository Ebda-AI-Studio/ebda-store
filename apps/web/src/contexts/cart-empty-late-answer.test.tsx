// @vitest-environment jsdom
/**
 * The cart is emptied while an answer is on its way (row 4033): that answer holds the old lines, and they must not come back.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act, cleanup, render } from '@testing-library/react';

const api = vi.hoisted(() => ({
  getCart: vi.fn(),
  syncCart: vi.fn(),
  addToCart: vi.fn(),
  updateCartItem: vi.fn(),
  removeCartItem: vi.fn(),
  removeCartBundle: vi.fn(),
  clearCart: vi.fn(),
}));
vi.mock('@/lib/api', () => ({ api }));
vi.mock('@/lib/track-cart-add', () => ({
  trackConfirmedAdd: vi.fn(),
  trackConfirmedBundleAdd: vi.fn(),
}));
vi.mock('@ebda/ui', () => {
  const toast = {
    addToast: vi.fn(() => 't'),
    replaceToast: vi.fn(() => 't'),
    updateToast: vi.fn(),
    success: vi.fn(),
    error: vi.fn(),
  };
  return { useToast: () => toast };
});
vi.mock('./LanguageContext', () => ({
  useLanguage: () => ({ t: (en: string) => en, language: 'en' }),
}));
vi.mock('./StoreContext', () => ({ useStore: () => ({ store: { id: 'store-1' } }) }));

import { CartProvider, useCart } from './CartContext';

const line = (id: string, quantity: number) => ({
  id,
  productId: `p-${id}`,
  quantity,
  variantId: null,
  product: { id: `p-${id}`, name: id, slug: id, price: 5000, images: [] },
});

let server: Map<string, number>;
let waiting: Array<() => void>;
const snapshot = () => ({
  success: true,
  data: { cart: { items: [...server].map(([id, q]) => line(id, q)), bundles: [] } },
});
/** The server handles the request as it arrives and writes its answer then; the answer travels when the test says so. */
const handled = (apply: () => void) => {
  apply();
  const written = snapshot();
  return new Promise(resolve => waiting.push(() => resolve(written)));
};

const mem = new Map<string, string>();
beforeEach(() => {
  mem.clear();
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, v),
      removeItem: (k: string) => void mem.delete(k),
    },
  });
  server = new Map([
    ['a', 2],
    ['b', 1],
  ]);
  waiting = [];
  api.getCart.mockReset().mockImplementation(async () => snapshot());
  api.updateCartItem
    .mockReset()
    .mockImplementation((id: string, q: number) => handled(() => server.set(id, q)));
  api.removeCartItem
    .mockReset()
    .mockImplementation((id: string) => handled(() => server.delete(id)));
  api.addToCart.mockReset().mockImplementation(() => handled(() => server.set('z', 1)));
  api.clearCart.mockReset().mockImplementation(async () => {
    server.clear();
    return { success: true };
  });
});
afterEach(() => cleanup());

let ctx!: ReturnType<typeof useCart>;
function Grab() {
  ctx = useCart();
  return null;
}
const shown = () => Object.fromEntries(ctx.items.map(i => [i.id, i.quantity]));
const run = async (change: () => unknown) => {
  await act(async () => {
    void Promise.resolve(change()).catch(() => {});
  });
};
const answerAll = async () => {
  while (waiting.length) await run(() => waiting.shift()!());
};

describe('an answer that was on its way when the cart was emptied', () => {
  beforeEach(async () => {
    render(
      <CartProvider>
        <Grab />
      </CartProvider>
    );
    await act(async () => {});
    expect(shown()).toEqual({ a: 2, b: 1 });
  });

  it.each<[string, () => unknown]>([
    ['a quantity change', () => ctx.updateQuantity('a', 3)],
    ['a removal', () => ctx.removeItem('a')],
    ['an add', () => ctx.addItem({ id: 'p-z', name: 'z', price: 5000, slug: 'z' })],
  ])('%s does not bring the lines back', async (_name, write) => {
    await run(write);
    await run(() => ctx.clearCart());
    await answerAll();
    expect(shown()).toEqual({});
  });
});

// The success page empties the cart while the page's first read is still on its way. Reading again only costs a request
// against the cart's rate limit, shared by everyone on one address: the emptying shows its own result.
describe('emptied while the first read of the page is on its way', () => {
  it('asks for the cart once, and keeps it empty', async () => {
    api.getCart.mockImplementation(() => handled(() => {}));
    render(
      <CartProvider>
        <Grab />
      </CartProvider>
    );
    await act(async () => {});
    await run(() => ctx.clearCart());
    await answerAll();
    expect(api.getCart).toHaveBeenCalledTimes(1);
    expect(shown()).toEqual({});
  });
});
