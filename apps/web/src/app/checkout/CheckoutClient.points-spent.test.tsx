// @vitest-environment jsdom
/**
 * The server refuses an order whose redeemed points were already spent. The page must then stop asking for those points: before the
 * fix the box stayed ticked with the old balance, so every further press sent the same points and got the same refusal.
 */
import React from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  balance: 510,
  orders: [] as Array<{ pointsToRedeem?: number; expectedTotal?: number }>,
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
    items: [
      {
        id: 'l1',
        productId: 'p1',
        name: 'Shirt',
        slug: 'shirt',
        price: 25000,
        quantity: 1,
        priceSource: 'base',
      },
    ],
    bundles: [],
    itemCount: 1,
    subtotal: 25000,
    total: 25000,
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
    createOrder: async (body: { pointsToRedeem?: number; expectedTotal?: number }) => {
      h.orders.push(body);
      if (body.pointsToRedeem) {
        h.balance = 200; // another order spent the rest
        return { success: false, error: { code: 'LOYALTY_POINTS_ALREADY_USED' } };
      }
      return { success: false, error: { code: 'ORDER_CREATE_FAILED' } };
    },
    get: async (path: string) => {
      if (path === '/addresses')
        return {
          success: true,
          data: {
            addresses: [{ governorate: 'Cairo', area: 'Maadi', street: 'Street 9', building: '4' }],
          },
        };
      if (path.endsWith('/loyalty/my-points'))
        return { success: true, data: { points: { points: h.balance, pointsValue: 1 } } };
      if (path.endsWith('/loyalty/info'))
        return {
          success: true,
          data: { enabled: true, pointsValue: 1, minRedeemPoints: 100, maxRedeemPercentage: 50 },
        };
      return { success: false };
    },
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

const wait = () => new Promise(r => setTimeout(r, 30));

beforeEach(() => {
  h.balance = 510;
  h.orders = [];
  Element.prototype.scrollIntoView = () => {}; // jsdom has none
  const m = new Map<string, string>();
  const storage = {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('sessionStorage', storage);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('points already spent by another order', () => {
  it('switches the points off, so the next press sends none and the total shown', async () => {
    const { container } = render(<CheckoutClient />);
    await act(wait);
    const submit = () =>
      act(async () => {
        fireEvent.submit(container.querySelector('#checkout-shipping-form')!);
        await wait();
      });
    const box = () =>
      Array.from(container.querySelectorAll('label'))
        .find(l => /Use loyalty points/.test(l.textContent ?? ''))!
        .querySelector('input')!;

    fireEvent.click(box());
    await submit(); // to the payment step
    await submit(); // refused: the points were spent
    expect(h.orders[0].pointsToRedeem).toBe(510);
    expect(container.textContent).toContain(
      'Your points balance has changed, so we removed the points discount. Review the new total and place your order again.'
    );
    expect(box().checked).toBe(false);
    expect(container.textContent).toContain('Balance: 200 points');
    expect(container.textContent).not.toMatch(/Loyalty points\D*5\.10/); // the discount line is gone

    await submit();
    expect(h.orders).toHaveLength(2);
    expect(h.orders[1].pointsToRedeem).toBeUndefined();
    // the total without the 510 piastres the points had taken off
    expect(h.orders[1].expectedTotal).toBe(h.orders[0].expectedTotal! + 510);
  });
});
