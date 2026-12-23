// @vitest-environment jsdom
/** A coupon on the cart is priced again each time the cart changes: the discount on screen is for what is in the cart now. */
import React from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  quoted: [] as number[],
  type: 'percentage',
  code: '',
  store: {
    store: { id: 's1', slug: 'shop', name: 'Shop', currency: 'EGP', theme: {}, settings: {} },
    layout: null,
    isPlatform: false,
    isLoading: false,
  },
  cart: {
    items: [{ id: 'l1', productId: 'p1', name: 'Shirt', slug: 'shirt', price: 1000, quantity: 3 }],
    bundles: [],
    itemCount: 3,
    subtotal: 3000,
    total: 3000,
    isLoading: false,
    isReady: true,
    priceChanged: false,
    acknowledgePrices: async () => {},
    refetchCart: () => {},
    clearCart: () => {},
    addItem: async () => {},
    updateQuantity: async () => {},
    removeItem: async () => {},
    removeBundle: async () => {},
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
  usePathname: () => '/cart',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next/link', () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('next/dynamic', () => ({ default: () => () => null }));
vi.mock('../../components', () => ({
  MinimalChrome: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  ShopChrome: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('../../components/MarketingPixels', () => ({ trackInitiateCheckout: () => {} }));
vi.mock('../../hooks/useWallet', () => ({
  useWallet: () => ({ wallet: null, isLoading: false, refresh: () => {} }),
}));
vi.mock('../../hooks/useLastListing', () => ({ useLastListing: () => '/products' }));
vi.mock('../../hooks/useTemplateComponents', () => ({
  useTemplateComponents: () => ({ components: null }),
}));
vi.mock('../../hooks/useDeliverySummary', () => ({
  useDeliverySummary: () => ({ summary: null }),
}));
vi.mock('../../hooks/useAutoPromotionPreview', () => ({ useAutoPromotionPreview: () => null }));
vi.mock('../../builder/render/PageDocument', () => ({
  PageMark: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  itemNodes: () => null,
  pageSectionsAround: () => ({ before: [], after: [] }),
  usePageDocument: () => null,
  withPageSettings: (_doc: unknown, layout: unknown) => layout,
}));
vi.mock('../../lib/api', () => ({
  api: {
    quoteOrder: async () => ({ success: false }),
    get: async () => ({ success: false }),
    post: async (path: string, body: { orderTotal: number }) => {
      if (!path.endsWith('/coupons/validate')) return { success: false };
      h.quoted.push(body.orderTotal);
      if (h.code) return { success: false, error: { code: h.code } };
      return {
        success: true,
        data: {
          coupon: { id: 'c1', code: 'SAVE10', name: 'Ten', type: h.type, value: 10 },
          discount: h.type === 'free_shipping' ? 0 : body.orderTotal / 10,
        },
      };
    },
  },
}));
vi.mock('../../contexts/StoreContext', () => ({
  useStore: () => h.store,
  useStoreUrl: () => (p: string) => p,
  useStoreTemplate: () => null,
}));
vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ user: null, isAuthenticated: false, isLoading: false }),
}));
vi.mock('../../contexts/CartContext', () => ({ useCart: () => h.cart }));
vi.mock('../../contexts/FeatureContext', () => ({
  useFeatures: () => ({ isEnabled: (f: string) => f === 'coupons' }),
}));
vi.mock('../../contexts/LanguageContext', async original => ({
  ...(await original<Record<string, unknown>>()),
  useLanguage: () => h.language,
}));
vi.mock('@ebda/ui', async original => ({
  ...(await original<Record<string, unknown>>()),
  useToast: () => ({ info: () => {}, success: () => {}, error: () => {}, addToast: () => {} }),
}));

import CartClient from './CartClient';

const settle = (ms = 30) =>
  act(async () => {
    await new Promise(r => setTimeout(r, ms));
  });

beforeEach(() => {
  Object.assign(h, { type: 'percentage', code: '' });
  h.cart = {
    ...h.cart,
    items: [{ ...h.cart.items[0]!, quantity: 3 }],
    itemCount: 3,
    subtotal: 3000,
    total: 3000,
  };
  h.quoted.length = 0;
  sessionStorage.clear();
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  const m = new Map<string, string>();
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
      removeItem: (k: string) => void m.delete(k),
    },
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('a coupon on the cart', () => {
  it('is priced again after the quantity changes', async () => {
    sessionStorage.setItem('force-promo-s1', 'SAVE10');
    const view = render(<CartClient />);
    await settle();
    expect(h.quoted).toEqual([3000]);

    h.cart = {
      ...h.cart,
      items: [{ ...h.cart.items[0]!, quantity: 1 }],
      itemCount: 1,
      subtotal: 1000,
      total: 1000,
    };
    view.rerender(<CartClient />);
    await settle();
    // not while the taps may still be coming: the route is limited
    expect(h.quoted).toEqual([3000]);
    await settle(600);
    expect(h.quoted).toEqual([3000, 1000]);
  });

  it('a free-delivery code says free delivery, never "0 off"', async () => {
    h.type = 'free_shipping';
    sessionStorage.setItem('force-promo-s1', 'SHIP');
    const view = render(<CartClient />);
    await settle();
    expect(view.container.textContent).toContain('Free delivery');
    expect(view.container.textContent).not.toMatch(/EGP\s?0 off/);
  });

  it('a lost answer on a later cart takes the discount off and keeps the code', async () => {
    sessionStorage.setItem('force-promo-s1', 'SAVE10');
    const view = render(<CartClient />);
    await settle();
    expect(view.container.textContent).toContain('SAVE10');
    h.code = 'NETWORK_ERROR';
    h.cart = {
      ...h.cart,
      items: [{ ...h.cart.items[0]!, quantity: 2 }],
      subtotal: 2000,
      total: 2000,
    };
    view.rerender(<CartClient />);
    await settle(600);
    expect(sessionStorage.getItem('force-promo-s1')).toBe('SAVE10');
    expect(view.container.textContent).not.toContain('SAVE10 —');
  });
});
