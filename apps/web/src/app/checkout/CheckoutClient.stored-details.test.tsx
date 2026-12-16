// @vitest-environment jsdom
/**
 * The checkout PAGE never shows one person the details of another. useAccountPrefill.test.tsx tests the helpers; here the page
 * itself is rendered, so a check that CheckoutClient no longer makes turns a test red: `ownerId` on the copy it saves and
 * `isOtherPersonsCopy` before it shows one (a guest after an account), `mayShowStoredForm` before it shows the form of this tab
 * (the sign-in is still loading).
 */
import React from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mona = {
  id: 'u1',
  email: 'mona@example.com',
  firstName: 'Mona',
  lastName: 'Adel',
  phone: '01000000001',
};
const omar = {
  id: 'u2',
  email: 'omar@example.com',
  firstName: 'Omar',
  lastName: 'Badr',
  phone: '01000000002',
};
const monasHome = { governorate: 'Cairo', area: 'Maadi', street: 'Street 9', building: '4' };

const h = vi.hoisted(() => ({
  auth: { user: null as unknown, isAuthenticated: false, isLoading: false },
  addresses: [] as unknown[],
  store: {
    store: { id: 's1', slug: 'shop', name: 'Shop', currency: 'EGP', theme: {}, settings: {} },
    layout: null,
    isPlatform: false,
    isLoading: false,
  },
  cart: {
    items: [{ id: 'l1', productId: 'p1', name: 'Shirt', slug: 'shirt', price: 25000, quantity: 1 }],
    bundles: [],
    itemCount: 1,
    subtotal: 25000,
    total: 25000,
    isLoading: false,
    isReady: true,
    refetchCart: () => {},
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
    createOrder: async () => ({ success: false }),
    get: async (path: string) =>
      path === '/addresses'
        ? { success: true, data: { addresses: h.addresses } }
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
import { loadCheckoutInfo, saveCheckoutInfo } from './_lib/savedCheckout';

type User = typeof mona | null;
/** Opens the checkout as this person and gives back what the whole page shows, the fields included. */
async function open(user: User, isLoading = false) {
  cleanup();
  h.auth = { user, isAuthenticated: !!user, isLoading };
  h.addresses = user === mona ? [monasHome] : [];
  const { container } = render(<CheckoutClient />);
  await act(async () => {
    await new Promise(r => setTimeout(r, 20));
  });
  const shown = () =>
    [
      container.textContent,
      ...Array.from(container.querySelectorAll<HTMLInputElement>('input, textarea')).map(
        i => i.value
      ),
    ].join('\n');
  const submit = () =>
    act(async () => {
      fireEvent.submit(container.querySelector('#checkout-shipping-form')!);
      await new Promise(r => setTimeout(r, 20));
    });
  return { container, shown, submit };
}
const MONAS = /Mona|Adel|mona@example|01000000001|Street 9|Maadi/;

const monasForm = { ...mona, ...monasHome, floor: '', apartment: '', landmark: '', notes: '' };
/** This tab's unfinished form, filled by Mona's account. */
function tabOfMona() {
  sessionStorage.setItem('force-checkout-form-s1', JSON.stringify(monasForm));
  sessionStorage.setItem('force-checkout-owner-s1', 'u1');
}

beforeEach(() => {
  sessionStorage.clear();
  Element.prototype.scrollIntoView = () => {}; // jsdom has none
  // Node's own (file-less) localStorage hides the jsdom one, so the test brings a plain store.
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
afterEach(cleanup);

describe('the checkout page and the details of another person', () => {
  it('a guest after an account, on the copy this page saved: nothing of it shows, its owner sees it again', async () => {
    const first = await open(mona);
    expect(first.shown()).toMatch(/mona@example/);
    expect(first.shown()).toMatch(/Street 9/);
    fireEvent.click(
      Array.from(first.container.querySelectorAll('label'))
        .find(l => /Save my info/.test(l.textContent ?? ''))!
        .querySelector('input[type="checkbox"]')!
    ); // "Save my info"
    await first.submit(); // to the payment step
    expect(first.shown()).toContain('payment step');
    await first.submit(); // places the order: the copy is saved now
    expect(loadCheckoutInfo('s1')).toMatchObject({ email: mona.email, street: 'Street 9' });

    sessionStorage.clear(); // a new visit, and the session has ended
    expect((await open(null)).shown()).not.toMatch(MONAS);
    sessionStorage.clear();
    expect((await open(omar)).shown()).not.toMatch(MONAS);
    sessionStorage.clear();
    expect((await open(mona)).shown()).toMatch(/Street 9/);
  });

  it('account B after account A: B sees the own details, not the tab or the copy of A', async () => {
    tabOfMona();
    saveCheckoutInfo('s1', { ...monasForm, governorateAr: '', areaAr: '', ownerId: 'u1' });
    const page = await open(omar);
    expect(page.shown()).toMatch(/omar@example/);
    expect(page.shown()).not.toMatch(MONAS);
  });

  it.each([
    ['nobody is known yet', null],
    ['another account is named already', omar],
  ] as const)('while the sign-in is still loading (%s) nothing stored shows', async (_n, user) => {
    tabOfMona();
    saveCheckoutInfo('s1', { ...monasForm, governorateAr: '', areaAr: '', ownerId: 'u1' });
    expect((await open(user, true)).shown()).not.toMatch(MONAS);
  });

  it('a guest keeps the own form and the own copy', async () => {
    sessionStorage.setItem('force-checkout-form-s1', JSON.stringify(monasForm));
    expect((await open(null, true)).shown()).toMatch(/Street 9/);
    sessionStorage.clear();
    saveCheckoutInfo('s1', { ...monasForm, governorateAr: '', areaAr: '' });
    expect((await open(null)).shown()).toMatch(/Street 9/);
  });
});
