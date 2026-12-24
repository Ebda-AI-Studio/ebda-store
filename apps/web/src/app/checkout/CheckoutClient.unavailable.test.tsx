// @vitest-environment jsdom
/**
 * Row 3834: the order is refused because products are no longer sold. The page is rendered and the order placed, so this covers the
 * way from the server's `details.productIds` to the NAMES the shopper reads. The server half is
 * apps/api/workers-test/checkout-unavailable-product.test.ts.
 */
import React from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const line = (id: string, name: string) => ({
  id: `l-${id}`,
  productId: id,
  name,
  slug: id,
  price: 25000,
  quantity: 1,
});

const h = vi.hoisted(() => ({
  refused: [] as string[],
  auth: {
    user: {
      id: 'u1',
      email: 'mona@example.com',
      firstName: 'Mona',
      lastName: 'Adel',
      phone: '01000000001',
    },
    isAuthenticated: true,
    isLoading: false,
  },
  store: {
    store: { id: 's1', slug: 'shop', name: 'Shop', currency: 'EGP', theme: {}, settings: {} },
    layout: null,
    isPlatform: false,
    isLoading: false,
  },
  cart: {
    items: [] as unknown[],
    bundles: [],
    itemCount: 3,
    subtotal: 75000,
    total: 75000,
    isLoading: false,
    isReady: true,
    refetchCart: async () => {},
    clearCart: () => {},
  },
  language: {
    language: 'en',
    isRtl: false,
    direction: 'ltr',
    setLanguage: () => {},
    t: (en: string) => en,
  },
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {}, prefetch: () => {}, back: () => {} }),
  usePathname: () => '/checkout',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next/link', () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('next/dynamic', () => ({ default: () => () => <p>payment step</p> }));
vi.mock('../../components', () => ({
  MinimalChrome: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('../../components/MarketingPixels', () => ({ trackInitiateCheckout: () => {} }));
vi.mock('../../hooks/useWallet', () => ({
  useWallet: () => ({ wallet: null, isLoading: false, refresh: () => {} }),
}));
vi.mock('../../hooks/useLastListing', () => ({ useLastListing: () => '/products' }));
vi.mock('../../lib/api', () => ({
  api: {
    quoteOrder: async () => ({ success: false }),
    createOrder: async () => ({
      success: false,
      error: {
        code: 'PRODUCT_NO_LONGER_AVAILABLE',
        message: 'a product in the cart is not available',
        details: { productIds: h.refused },
      },
    }),
    get: async (path: string) =>
      path === '/addresses'
        ? {
            success: true,
            data: {
              addresses: [
                { governorate: 'Cairo', area: 'Maadi', street: 'Street 9', building: '4' },
              ],
            },
          }
        : { success: false },
    post: async (path: string) =>
      path.endsWith('/shipping/calculate')
        ? { success: true, data: { shippingCost: 4500, matched: true, storeHasAreaRates: true } }
        : { success: false },
  },
}));
vi.mock('../../contexts/StoreContext', () => ({
  useStore: () => h.store,
  useStoreUrl: () => (p: string) => p,
}));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => h.auth }));
vi.mock('../../contexts/CartContext', () => ({ useCart: () => h.cart }));
vi.mock('../../contexts/LanguageContext', async original => ({
  ...(await original<Record<string, unknown>>()),
  useLanguage: () => h.language,
}));

import CheckoutClient from './CheckoutClient';

const settle = () => new Promise(r => setTimeout(r, 20));

beforeEach(() => {
  h.cart.items = [line('p1', 'Shirt'), line('p2', 'Abaya'), line('p3', 'Scarf')];
  Element.prototype.scrollIntoView = () => {}; // jsdom has none
  const m = new Map<string, string>();
  const storage = {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('sessionStorage', storage);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('an order refused for products that are no longer sold', () => {
  it.each([
    [['p2'], 'Remove: Abaya'],
    [['p1', 'p3'], 'Remove: Shirt, Scarf'],
  ])('%j: the page names them', async (refused, words) => {
    h.refused = refused;
    const { container } = render(<CheckoutClient />);
    await act(settle);
    const submit = () =>
      act(async () => {
        fireEvent.submit(container.querySelector('#checkout-shipping-form')!);
        await settle();
      });
    await submit(); // to the payment step
    await submit(); // places the order: refused
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(words);
  });
});
