// @vitest-environment jsdom
/**
 * Back from the payment company: the success page loads afresh and clears the cart while the browser still keeps the bought lines.
 * The order already emptied the server cart, so the start-up must not send those lines back.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { useEffect } from 'react';
import { render, act, cleanup } from '@testing-library/react';

const h = vi.hoisted(() => ({
  getCart: vi.fn(async () => ({ success: true, data: { cart: { items: [], bundles: [] } } })),
  syncCart: vi.fn(async () => ({ success: true })),
  clearCart: vi.fn(async () => ({ success: true })),
}));
vi.mock('@/lib/api', () => ({ api: h }));
vi.mock('@ebda/ui', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('./LanguageContext', () => ({
  useLanguage: () => ({ t: (en: string) => en, language: 'en' }),
}));
vi.mock('./StoreContext', () => ({ useStore: () => ({ store: { id: 'store-1' } }) }));

import { CartProvider, useCart } from './CartContext';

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
});
afterEach(() => cleanup());

/** What SuccessClient does on mount. */
function PaidPage() {
  const { clearCart, items } = useCart();
  useEffect(() => {
    void clearCart();
  }, [clearCart]);
  return <span data-testid="n">{items.length}</span>;
}

describe('the cart after a payment at the payment company', () => {
  it('stays empty: the bought lines are not sent back to the server', async () => {
    mem.set(
      'ebda-store-cart:store-1',
      JSON.stringify([{ id: 'l1', productId: 'p1', name: 'Shirt', price: 1000, quantity: 1 }])
    );
    const view = render(
      <CartProvider>
        <PaidPage />
      </CartProvider>
    );
    await act(async () => {
      await new Promise(r => setTimeout(r, 30));
    });
    expect(h.clearCart).toHaveBeenCalled();
    expect(h.syncCart).not.toHaveBeenCalled();
    expect(view.getByTestId('n').textContent).toBe('0');
  });

  // The success page waits for the payment answer before it clears, so the start-up may be re-sending the lines by then.
  it.each(['while', 'after'])('a clear that comes %s that re-send still ends empty', async when => {
    mem.set(
      'ebda-store-cart:store-1',
      JSON.stringify([{ id: 'l1', productId: 'p1', name: 'Shirt', price: 1000, quantity: 1 }])
    );
    const log: string[] = [];
    let arrive = () => {};
    h.syncCart.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          arrive = () => {
            log.push('sync done');
            resolve({ success: true });
          };
        })
    );
    h.clearCart.mockImplementationOnce(async () => {
      log.push('clear');
      return { success: true };
    });
    let clear = async () => {};
    function Page() {
      const cart = useCart();
      clear = cart.clearCart;
      return <span data-testid="n">{cart.items.length}</span>;
    }
    const tick = () => new Promise(r => setTimeout(r, 30));
    const view = render(
      <CartProvider>
        <Page />
      </CartProvider>
    );
    await act(tick);
    expect(h.syncCart).toHaveBeenCalled();
    if (when === 'after') await act(async () => (arrive(), await tick()));
    await act(async () => {
      const done = clear();
      if (when === 'while') arrive();
      await done;
      await tick();
    });
    expect(log).toEqual(['sync done', 'clear']);
    expect(view.getByTestId('n').textContent).toBe('0');
    expect(JSON.parse(mem.get('ebda-store-cart:store-1') ?? '[]')).toEqual([]);
  });
});
