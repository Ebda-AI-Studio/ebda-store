// @vitest-environment jsdom
/**
 * The checkout PAGE at payment: a lost answer retries the payment of the order that exists (never a second order), the pay
 * button asks for what is left after the wallet, and the area quote does not undo a free-delivery coupon.
 */
import React from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  step: { total: 0 } as { total: number; select?: (provider: string) => void },
  createOrder: vi.fn(),
  pay: vi.fn(),
  readFails: 0,
  provider: 'kashier',
  refetchCart: vi.fn(async () => {}),
  wallet: null as unknown,
  coupon: null as unknown,
  store: {
    store: { id: 's1', slug: 'shop', name: 'Shop', currency: 'EGP', theme: {}, settings: {} },
    layout: null,
    isPlatform: false,
    isLoading: false,
  },
  auth: { user: null, isAuthenticated: false, isLoading: false },
  cart: {
    items: [{ id: 'l1', productId: 'p1', name: 'Shirt', slug: 'shirt', price: 25000, quantity: 1 }],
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
vi.mock('next/dynamic', () => ({
  default:
    () =>
    (props: {
      total?: number;
      selectedProvider?: string;
      onSelectProvider?: (p: string) => void;
    }) => {
      if (props.selectedProvider !== undefined) {
        h.step.total = props.total!;
        h.step.select = props.onSelectProvider;
      }
      return <p>payment step</p>;
    },
}));
vi.mock('../../components', () => ({
  MinimalChrome: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('../../components/MarketingPixels', () => ({ trackInitiateCheckout: () => {} }));
vi.mock('../../hooks/useWallet', () => ({
  useWallet: () => ({ wallet: h.wallet, isLoading: false, refresh: () => {} }),
}));
vi.mock('../../hooks/useLastListing', () => ({ useLastListing: () => '/products' }));
vi.mock('../../lib/api', () => ({
  api: {
    quoteOrder: async () => ({ success: false }),
    createOrder: h.createOrder,
    getOrder: async () =>
      h.readFails-- > 0
        ? { success: false }
        : {
            success: true,
            data: {
              order: {
                orderNumber: '1001',
                total: 29500,
                walletAmount: 2000,
                shippingAddress: { address1: 'Old Street 9', city: 'Cairo' },
                items: [{ id: 'i1', quantity: 1, product: { name: 'Shirt' } }],
              },
            },
          },
    get: async (path: string) =>
      path === '/payments/config'
        ? { success: true, data: { providers: [h.provider], defaultProvider: h.provider } }
        : { success: false },
    post: async (path: string, body: unknown) => {
      if (path === '/payments/create') return h.pay(body);
      if (path.endsWith('/shipping/calculate'))
        return {
          success: true,
          data: { shippingCost: 4500, matched: true, storeHasAreaRates: true },
        };
      if (path.endsWith('/coupons/validate') && h.coupon)
        return { success: true, data: { coupon: h.coupon, discount: 0 } };
      return { success: false };
    },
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

const wait = () =>
  act(async () => {
    await new Promise(r => setTimeout(r, 30));
  });

/** A filled form, carried to the payment step. */
async function openPaymentStep() {
  const { container } = render(<CheckoutClient />);
  await wait();
  const submit = async () => {
    fireEvent.submit(container.querySelector('#checkout-shipping-form')!);
    await wait();
  };
  await submit();
  expect(container.textContent).toContain('payment step');
  return { container, submit };
}

beforeEach(() => {
  sessionStorage.clear();
  h.wallet = null;
  h.coupon = null;
  h.step.total = 0;
  h.readFails = 0;
  h.provider = 'kashier';
  h.createOrder.mockReset().mockResolvedValue({
    success: true,
    data: { order: { id: 'o1', total: 29500, walletAmount: 0 } },
  });
  h.pay.mockReset().mockResolvedValue({ success: false, error: { code: 'NETWORK_ERROR' } });
  Element.prototype.scrollIntoView = () => {};
  const m = new Map<string, string>();
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
      removeItem: (k: string) => void m.delete(k),
    },
  });
  sessionStorage.setItem(
    'force-checkout-form-s1',
    JSON.stringify({
      firstName: 'Mona',
      lastName: 'Adel',
      phone: '01000000001',
      email: '',
      governorate: 'Cairo',
      area: 'Maadi',
      street: 'Street 9',
      building: '4',
      floor: '',
      apartment: '',
      landmark: '',
      notes: '',
    })
  );
});
afterEach(cleanup);

describe('the connection drops while the payment is being opened', () => {
  // The form is gone, so nothing edited after the order was placed can be shown against it.
  it('shows the order as placed and pays that one, with no form and no second order', async () => {
    const page = await openPaymentStep();
    await page.submit();
    expect(page.container.querySelector('#checkout-shipping-form')).toBeNull();
    const shown = page.container.textContent ?? '';
    expect(shown).toContain('Your order is saved');
    expect(shown).toContain('#1001');
    expect(shown).toContain('1×');
    expect(shown).toContain('Old Street 9');
    expect(shown).toContain('275'); // 295.00 less 20.00 from the wallet
    const pay = Array.from(page.container.querySelectorAll('button')).find(
      b => b.textContent === 'Pay for this order'
    )!;
    fireEvent.click(pay);
    await wait();
    expect(h.createOrder).toHaveBeenCalledTimes(1);
    expect(h.pay).toHaveBeenCalledTimes(2);
    expect(h.pay.mock.calls[1]![0]).toMatchObject({ orderId: 'o1', provider: 'kashier' });
  });
});

describe('a first order finished after the server refused a changed one', () => {
  it('is paid the way it was placed, not the way picked since', async () => {
    const answer = (error: unknown) => ({ success: false, error });
    h.createOrder.mockResolvedValueOnce(answer({ code: 'TIMEOUT' })).mockResolvedValueOnce(
      answer({
        code: 'IDEMPOTENCY_CONFLICT',
        details: { reason: 'changed', orderNumber: '1001', cartClaimed: true },
      })
    );
    const page = await openPaymentStep();
    const button = (label: string) =>
      Array.from(page.container.querySelectorAll('button')).find(b => b.textContent === label)!;
    await page.submit();
    await act(async () => h.step.select!('cod'));
    await page.submit();
    fireEvent.click(button('Finish the first order'));
    await wait();
    expect(page.container.textContent).toContain('Your order is saved');
    fireEvent.click(button('Pay for this order'));
    await wait();
    expect(h.pay).toHaveBeenCalledTimes(2);
    for (const [body] of h.pay.mock.calls) expect(body).toMatchObject({ provider: 'kashier' });
  });
});

describe('a cash order whose answer was lost', () => {
  it('is confirmed, not paid, and says so when the retry fails too', async () => {
    h.provider = 'cod';
    const page = await openPaymentStep();
    await page.submit();
    const buttons = Array.from(page.container.querySelectorAll('button'));
    expect(buttons.map(b => b.textContent)).not.toContain('Pay for this order');
    fireEvent.click(buttons.find(b => b.textContent === 'Confirm order')!);
    await wait();
    expect(page.container.textContent).toContain(
      "We couldn't confirm your order. Try again or contact the store."
    );
    expect(page.container.textContent).not.toContain('payment page');
  });
});

describe('the kept order cannot be read', () => {
  it('offers no pay button until it is on screen', async () => {
    const page = await openPaymentStep();
    h.readFails = 1;
    await page.submit();
    const button = (label: string) =>
      Array.from(page.container.querySelectorAll('button')).find(b => b.textContent === label);
    expect(button('Pay for this order')).toBeUndefined();
    fireEvent.click(button('Try again')!);
    await wait();
    expect(page.container.textContent).toContain('#1001');
    expect(button('Pay for this order')).toBeDefined();
  });
});

describe('what the pay button asks for', () => {
  it('takes off what the wallet covers', async () => {
    h.wallet = { balance: 10000, checkoutAvailable: true };
    const page = await openPaymentStep();
    expect(h.step.total).toBe(29500);
    const tick = Array.from(page.container.querySelectorAll('label'))
      .find(l => /Use wallet balance/.test(l.textContent ?? ''))!
      .querySelector('input')!;
    fireEvent.click(tick);
    await wait();
    expect(h.step.total).toBe(19500);
  });

  it('keeps delivery free for a free-delivery coupon after the area is quoted', async () => {
    h.coupon = { id: 'c1', code: 'FREESHIP', name: 'Free', type: 'free_shipping', value: 0 };
    sessionStorage.setItem('force-promo-s1', 'FREESHIP');
    await openPaymentStep();
    expect(h.step.total).toBe(25000);
  });
});
