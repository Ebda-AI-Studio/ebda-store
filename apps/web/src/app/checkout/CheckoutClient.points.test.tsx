// @vitest-environment jsdom
/**
 * FOUND 2026-12-17: a wholesale shopper picked their points, saw the discount, and the order did not take it. Points are not taken off
 * items at a wholesale or quantity price (Ruling B2B-M3): the checkout PAGE must say it before the shopper picks, and never show a
 * discount the server will not give. The page is rendered with the cart lines the server priced (`priceSource`).
 */
import React from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const line = (id: string, price: number, priceSource: 'base' | 'tier' | 'group') => ({
  id,
  productId: `p-${id}`,
  name: `Item ${id}`,
  slug: id,
  price,
  quantity: 1,
  priceSource,
});
const h = vi.hoisted(() => ({
  lang: 'en' as 'en' | 'ar',
  balance: 510,
  min: 100,
  items: [] as Array<{ price: number; quantity: number }>,
  store: {
    store: { id: 's1', slug: 'shop', name: 'Shop', currency: 'EGP', theme: {}, settings: {} },
    layout: null,
    isPlatform: false,
    isLoading: false,
  },
  auth: {
    user: { id: 'u1', email: 'a@example.com', firstName: 'A', lastName: 'B', phone: '' },
    isAuthenticated: true,
    isLoading: false,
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
    createOrder: async () => ({ success: false }),
    post: async () => ({ success: false }),
    get: async (path: string) =>
      path.endsWith('/loyalty/my-points')
        ? { success: true, data: { points: { points: h.balance, pointsValue: 1 } } }
        : path.endsWith('/loyalty/info')
          ? {
              success: true,
              data: {
                enabled: true,
                pointsValue: 1,
                minRedeemPoints: h.min,
                maxRedeemPercentage: 50,
              },
            }
          : { success: false },
  },
}));
vi.mock('../../contexts/StoreContext', () => ({
  useStore: () => h.store,
  useStoreUrl: () => (p: string) => p,
}));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => h.auth }));
vi.mock('../../contexts/CartContext', () => {
  let held: { items: unknown; cart: object } | null = null;
  return {
    useCart: () => {
      if (held?.items !== h.items) {
        const subtotal = h.items.reduce((n, i) => n + i.price * i.quantity, 0);
        held = {
          items: h.items,
          cart: {
            items: h.items,
            bundles: [],
            itemCount: h.items.length,
            subtotal,
            total: subtotal,
            isLoading: false,
            isReady: true,
            refetchCart: () => {},
            clearCart: () => {},
          },
        };
      }
      return held!.cart;
    },
  };
});
vi.mock('../../contexts/LanguageContext', async original => ({
  ...(await original<Record<string, unknown>>()),
  useLanguage: () => ({
    language: h.lang,
    isRtl: h.lang === 'ar',
    direction: h.lang === 'ar' ? 'rtl' : 'ltr',
    setLanguage: () => {},
    t: (en: string, ar?: string) => (h.lang === 'ar' ? (ar ?? en) : en),
  }),
}));

import CheckoutClient from './CheckoutClient';

async function open(items: ReturnType<typeof line>[]) {
  h.items = items;
  const { container } = render(<CheckoutClient />);
  await act(async () => {
    await new Promise(r => setTimeout(r, 20));
  });
  const label = Array.from(container.querySelectorAll('label')).find(l =>
    /Use loyalty points|استخدام نقاط الولاء/.test(l.textContent ?? '')
  )!;
  return { text: () => container.textContent ?? '', box: label.querySelector('input')!, container };
}

beforeEach(() => {
  Object.assign(h, { lang: 'en', balance: 510, min: 100 });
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

describe('points at the checkout', () => {
  it.each(['group', 'tier'] as const)(
    'a cart of %s-priced items: the box is off and the reason is there before any click',
    async source => {
      const p = await open([line('a', 436_500, source)]);
      expect(p.box.disabled).toBe(true);
      expect(p.box.checked).toBe(false);
      expect(p.text()).toContain(
        "Points can't be used on items at a wholesale or quantity price. Your points stay in your balance."
      );
      const reason = document.getElementById(p.box.getAttribute('aria-describedby') ?? '');
      expect(reason?.textContent).toMatch(/wholesale or quantity price/);
    }
  );

  it('the same in Arabic', async () => {
    h.lang = 'ar';
    const p = await open([line('a', 436_500, 'group')]);
    expect(p.box.disabled).toBe(true);
    expect(p.text()).toContain('مينفعش تستخدم النقاط على أصناف بسعر الجملة أو سعر الكمية');
  });

  it('a mixed cart: the discount counts the regular-price items only, and the page says so before the pick', async () => {
    // 4,365.00 at the group price + 10.00 regular; half of the 10.00 may be paid with points = 5.00, not 5.10
    const p = await open([line('a', 436_500, 'group'), line('b', 1_000, 'base')]);
    expect(p.box.disabled).toBe(false);
    expect(p.text()).toContain('Points only count toward regular-price items');
    fireEvent.click(p.box);
    const points = p.container.querySelector<HTMLInputElement>(
      'input[aria-label="Points to redeem"]'
    )!;
    expect(points.value).toBe('500');
    expect(p.text()).toMatch(/Loyalty points\D*5(\.00)?(?!\d|\.\d*[1-9])/);
  });

  it('a regular cart is as before: all the points, no note', async () => {
    const p = await open([line('a', 369_000, 'base')]);
    expect(p.box.disabled).toBe(false);
    expect(p.text()).not.toMatch(/wholesale or quantity price/);
    fireEvent.click(p.box);
    expect(p.text()).toMatch(/Loyalty points\D*5\.10/);
  });

  it('a balance under the minimum, and an order too small for it, say so before the pick', async () => {
    h.balance = 60;
    const low = await open([line('a', 369_000, 'base')]);
    expect(low.box.disabled).toBe(true);
    expect(low.text()).toContain('You need at least 100 points to use them.');
    cleanup();
    h.balance = 510;
    const small = await open([line('a', 150, 'base')]);
    expect(small.box.disabled).toBe(true);
    expect(small.text()).toContain(
      'This order is too small to use points. The minimum is 100 points.'
    );
  });
});
