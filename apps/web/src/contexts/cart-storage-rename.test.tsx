// @vitest-environment jsdom
/**
 * The shop keeps the cart in local storage under `ebda-store-cart:<store id>` (it used to start with the old product name).
 * A shopper whose browser still holds the OLD names keeps the cart: it is read from the old key, moved to the new one
 * (the old one is removed), and only the new names are ever written.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render, act, cleanup } from '@testing-library/react';

vi.mock('@/lib/api', () => ({
  api: { getCart: vi.fn(() => new Promise(() => {})), syncCart: vi.fn() },
}));
vi.mock('@ebda/ui', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('./LanguageContext', () => ({
  useLanguage: () => ({ t: (en: string) => en, language: 'en' }),
}));
vi.mock('./StoreContext', () => ({ useStore: () => ({ store: { id: 'store-1' } }) }));

import { CartProvider, useCart, hasLocalCart } from './CartContext';
import { adoptOldCartKeys, cartStorageKeyFor } from './cart-storage-keys';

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

const LINE = { id: 'l1', productId: 'p1', name: 'Tee', price: 100, quantity: 2 };
const BOX = {
  id: 'cb1',
  bundleId: 'b1',
  name: 'Box',
  quantity: 1,
  unitPrice: 1,
  total: 1,
  available: 5,
};
const OLD = 'force-store-cart:store-1';
const NEW = 'ebda-store-cart:store-1';

function Probe() {
  const { items, bundles } = useCart();
  return (
    <span data-testid="n">
      {items.length}/{bundles.length}
    </span>
  );
}

describe('cart storage key: ebda-store-cart:<store id>', () => {
  it('the key names say ebda, never force', () => {
    expect(cartStorageKeyFor('store-1')).toBe(NEW);
    expect(cartStorageKeyFor(undefined)).toBe('ebda-store-cart');
    expect(cartStorageKeyFor('demo')).toBe('ebda-store-cart');
  });

  it('a cart under the old key is shown at first paint, moved to the new key, and the old key is gone', async () => {
    mem.set(OLD, JSON.stringify([LINE]));
    mem.set(`${OLD}:bundles`, JSON.stringify([BOX]));
    const view = render(
      <CartProvider>
        <Probe />
      </CartProvider>
    );
    await act(async () => {});
    expect(view.getByTestId('n').textContent).toBe('1/1');
    expect(mem.get(NEW)).toBe(JSON.stringify([LINE]));
    expect(mem.get(`${NEW}:bundles`)).toBe(JSON.stringify([BOX]));
    expect([...mem.keys()].filter(k => k.startsWith('force-'))).toEqual([]);
  });

  it('the new key wins when both exist; the old copy is dropped', () => {
    mem.set(NEW, JSON.stringify([LINE]));
    mem.set(OLD, JSON.stringify([{ ...LINE, id: 'old' }]));
    adoptOldCartKeys(NEW);
    expect(mem.get(NEW)).toBe(JSON.stringify([LINE]));
    expect(mem.has(OLD)).toBe(false);
  });

  it('the start-up check for a cart to send counts a cart under the old key', () => {
    mem.set(OLD, JSON.stringify([LINE]));
    expect(hasLocalCart('store-1')).toBe(true);
    expect(mem.has(NEW)).toBe(true);
  });

  it('a storage that throws leaves the cart alone and does not crash', () => {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: {
        getItem: () => {
          throw new Error('blocked');
        },
        setItem: () => {
          throw new Error('blocked');
        },
        removeItem: () => {
          throw new Error('blocked');
        },
      },
    });
    expect(() => adoptOldCartKeys(NEW)).not.toThrow();
  });
});
