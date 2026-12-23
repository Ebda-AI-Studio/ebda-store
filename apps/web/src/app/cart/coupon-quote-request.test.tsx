// @vitest-environment jsdom
/**
 * P0-1: a coupon never discounts a bundle (Ruling B1), so what the cart and the checkout SEND to `coupons/validate` is the
 * loose lines only. This renders both pages with a base-priced line, a tier-priced line and a bundle, and reads the request
 * body that was posted: the tier line counts towards the loose totals but not towards the discount basis (B2B-5, B2B-M2),
 * on every path: the code stored from before (applied by itself) and a code typed in and applied by hand.
 */
import React from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  posted: [] as Array<{ path: string; body: Record<string, unknown> }>,
  auth: { user: null, isAuthenticated: false, isLoading: false },
  store: {
    store: { id: 's1', slug: 'shop', name: 'Shop', currency: 'EGP', theme: {}, settings: {} },
    layout: null,
    isPlatform: false,
    isLoading: false,
  },
  // base line 3 x 1000 = 3000; tier line 2 x 700 = 1400; one bundle box of 12000; the cart shows 16400
  cart: {
    items: [
      { id: 'l1', productId: 'p1', name: 'Shirt', slug: 'shirt', price: 1000, quantity: 3 },
      {
        id: 'l2',
        productId: 'p2',
        name: 'Socks',
        slug: 'socks',
        price: 700,
        quantity: 2,
        priceSource: 'tier' as const,
      },
    ],
    bundles: [
      {
        id: 'cb1',
        bundleId: 'b1',
        name: 'Box',
        quantity: 1,
        unitPrice: 12000,
        total: 12000,
        available: 5,
      },
    ],
    itemCount: 6,
    subtotal: 16400,
    total: 16400,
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
    createOrder: async () => ({ success: false }),
    get: async () => ({ success: false }),
    post: async (path: string, body: Record<string, unknown>) => {
      h.posted.push({ path, body });
      return { success: false };
    },
  },
}));
vi.mock('../../contexts/StoreContext', () => ({
  useStore: () => h.store,
  useStoreUrl: () => (p: string) => p,
  useStoreTemplate: () => null,
}));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => h.auth }));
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
import CheckoutClient from '../checkout/CheckoutClient';

/** What both pages must send: never the box; the tier line only in the loose totals. */
const LOOSE_ONLY = {
  orderTotal: 3000,
  cartItems: [{ productId: 'p1', quantity: 3, lineTotal: 3000 }],
  looseOrderTotal: 4400,
  looseCartItems: [
    { productId: 'p1', quantity: 3, lineTotal: 3000 },
    { productId: 'p2', quantity: 2, lineTotal: 1400 },
  ],
};

const settle = () =>
  act(async () => {
    await new Promise(r => setTimeout(r, 30));
  });
const quotes = () => h.posted.filter(p => p.path.endsWith('/coupons/validate'));

beforeEach(() => {
  h.posted.length = 0;
  sessionStorage.clear();
  Element.prototype.scrollIntoView = () => {}; // jsdom has none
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

describe.each([
  ['cart', CartClient],
  ['checkout', CheckoutClient],
] as const)('the %s quotes a coupon against the loose lines only', (_name, Page) => {
  it('for the code stored from before', async () => {
    sessionStorage.setItem('force-promo-s1', 'SAVE10');
    render(<Page />);
    await settle();
    expect(quotes()).toHaveLength(1);
    expect(quotes()[0]!.body).toMatchObject({ code: 'SAVE10', ...LOOSE_ONLY });
  });

  it('for a code typed in and applied by hand', async () => {
    const view = render(<Page />);
    await settle();
    expect(quotes()).toHaveLength(0);
    const field = view.getAllByLabelText('Coupon code')[0] as HTMLInputElement;
    fireEvent.change(field, { target: { value: 'SAVE10' } });
    const apply = view.getAllByRole('button', { name: 'Apply' })[0]!;
    fireEvent.click(apply);
    await settle();
    expect(quotes()).toHaveLength(1);
    expect(quotes()[0]!.body).toMatchObject({ code: 'SAVE10', ...LOOSE_ONLY });
  });
});
