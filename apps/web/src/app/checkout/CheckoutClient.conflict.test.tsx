// @vitest-environment jsdom
/**
 * The order was placed but its answer never arrived; the shopper then changes the street and presses the button again. The page must
 * not end there: it says which order exists, and one button finishes THAT order with the details and the key it was sent with.
 */
import React from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  push: vi.fn(),
  createOrder: vi.fn(),
  pay: vi.fn(),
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
  auth: { user: null, isAuthenticated: false, isLoading: false },
  store: {
    store: {
      id: 's1',
      slug: 'shop',
      name: 'Shop',
      phone: '01000000009',
      currency: 'EGP',
      theme: {},
      settings: {},
    },
    layout: null,
    isPlatform: false,
    isLoading: false,
  },
  language: {
    language: 'en',
    isRtl: false,
    direction: 'ltr',
    setLanguage: () => {},
    t: (en: string) => en,
  },
  router: {} as Record<string, unknown>,
}));
vi.mock('next/navigation', () => ({
  useRouter: () => h.router,
  usePathname: () => '/checkout',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next/link', () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));
// the payment step is loaded lazily: its stand-in keeps the delivery picker the page hands to it
vi.mock('next/dynamic', () => ({
  default:
    () =>
    ({ deliverySection }: { deliverySection?: React.ReactNode }) => (
      <div>
        <p>payment step</p>
        {deliverySection}
      </div>
    ),
}));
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
    createOrder: h.createOrder,
    get: async (path: string) =>
      path === '/payments/config'
        ? {
            success: true,
            data: {
              providers: [],
              defaultProvider: 'cod',
              cod: { fixedFee: 0, displayName: 'Cash on Delivery', displayNameAr: null },
            },
          }
        : { success: false },
    post: async (path: string, body: unknown) =>
      path.endsWith('/shipping/calculate')
        ? { success: true, data: { shippingCost: 4500, matched: true, storeHasAreaRates: true } }
        : path === '/payments/create'
          ? h.pay(body)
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

const form = {
  firstName: 'Mona',
  lastName: 'Adel',
  email: 'mona@example.com',
  phone: '01000000001',
  governorate: 'Cairo',
  area: 'Maadi',
  street: 'Street 9',
  building: '4',
  floor: '',
  apartment: '',
  landmark: '',
  notes: '',
};
const settle = () => new Promise(r => setTimeout(r, 20));

beforeEach(() => {
  // clearAllMocks keeps answers queued with `Once`: a test that stops early must not answer the next one's orders
  h.createOrder.mockReset();
  h.pay.mockReset();
  h.router = { push: h.push, replace: () => {}, prefetch: () => {}, back: () => {} };
  sessionStorage.clear();
  sessionStorage.setItem('force-checkout-form-s1', JSON.stringify(form));
  Element.prototype.scrollIntoView = () => {}; // jsdom has none
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it('lost answer, changed street: the first order is named and finished with its own details and key', async () => {
  h.createOrder
    .mockResolvedValueOnce({ success: false, error: { code: 'TIMEOUT', message: 'slow' } })
    .mockResolvedValueOnce({
      success: false,
      error: {
        code: 'IDEMPOTENCY_CONFLICT',
        message: 'x',
        details: { reason: 'changed', orderNumber: '1001', cartClaimed: true },
      },
    })
    .mockResolvedValueOnce({
      success: true,
      data: { order: { id: 'o1', total: 29500, walletAmount: 0 } },
    });
  h.pay.mockResolvedValue({ success: true, data: { cod: true } });

  const view = render(<CheckoutClient />);
  const { container } = view;
  await act(settle);
  const submit = () =>
    act(async () => {
      fireEvent.submit(container.querySelector('#checkout-shipping-form')!);
      await settle();
    });
  const button = (label: RegExp) =>
    Array.from(container.querySelectorAll('button')).find(b => label.test(b.textContent ?? ''));

  await submit(); // to the payment step
  await submit(); // the order is placed, the answer is lost
  expect(h.createOrder).toHaveBeenCalledTimes(1);

  await act(async () => {
    fireEvent.click(button(/Shipping/)!); // back to the address
    await settle();
  });
  const street = Array.from(container.querySelectorAll('input')).find(i => i.value === 'Street 9')!;
  await act(async () => {
    fireEvent.change(street, { target: { value: 'Street 77' } });
    await settle();
  });
  await submit();
  await submit(); // the same key, another street
  expect(h.createOrder).toHaveBeenCalledTimes(2);
  expect(container.textContent).toContain('1001');
  expect(container.textContent).toContain('Call the shop');
  expect(h.push).not.toHaveBeenCalled(); // never a success page for the old details
  // before the tap: the address and the payment method the first order really goes ahead with, not the ones just typed
  const shown = container.querySelector('[data-testid="first-order-details"]')!;
  expect(shown.textContent).toContain('Street 9');
  expect(shown.textContent).not.toContain('Street 77');
  expect(shown.textContent).toContain('Cash on Delivery');

  // another shopper on the same page (signed in meanwhile) sees neither the details nor the button
  const guest = h.auth;
  h.auth = { user: { id: 'u2' }, isAuthenticated: true, isLoading: false } as never;
  view.rerender(<CheckoutClient />);
  await act(settle);
  expect(container.querySelector('[data-testid="first-order-details"]')).toBeNull();
  expect(button(/Finish the first order/)).toBeUndefined();
  expect(container.textContent).not.toContain('Finish that order'); // nor a sentence about a button that is not there
  expect(container.textContent).toContain('Contact the shop about the change');
  h.auth = guest;
  view.rerender(<CheckoutClient />);
  await act(settle);

  await act(async () => {
    fireEvent.click(button(/Finish the first order/)!);
    await settle();
  });
  const [first, changed, finished] = h.createOrder.mock.calls;
  expect(changed![0].shippingAddress.street).toBe('Street 77');
  expect(changed![1]).toEqual(first![1]); // one key all along
  expect(finished).toEqual(first);
  expect(h.pay).toHaveBeenCalledTimes(1);
  expect(h.push).toHaveBeenCalledWith(expect.stringContaining('/checkout/success?orderId=o1'));
});

const noAnswer = { success: false, error: { code: 'TIMEOUT', message: 'slow' } };
const changed = {
  success: false,
  error: {
    code: 'IDEMPOTENCY_CONFLICT',
    message: 'x',
    details: { reason: 'changed', orderNumber: '1001', cartClaimed: true },
  },
};
const placed = {
  success: true,
  data: { order: { id: 'o1', total: 29500, walletAmount: 0 } },
};

async function openPage() {
  h.pay.mockResolvedValue({ success: true, data: { cod: true } });
  const view = render(<CheckoutClient />);
  const { container } = view;
  await act(settle);
  const button = (label: RegExp) =>
    Array.from(container.querySelectorAll('button')).find(b => label.test(b.textContent ?? ''));
  const click = (label: RegExp) =>
    act(async () => {
      fireEvent.click(button(label)!);
      await settle();
    });
  const submit = () =>
    act(async () => {
      fireEvent.submit(container.querySelector('#checkout-shipping-form')!);
      await settle();
    });
  const again = async () => {
    view.rerender(<CheckoutClient />);
    await act(settle);
  };
  /** back to the address, another street, and the order sent again */
  const sendWithStreet = async (from: string, to: string) => {
    await click(/Shipping/);
    const street = Array.from(container.querySelectorAll('input')).find(i => i.value === from)!;
    await act(async () => {
      fireEvent.change(street, { target: { value: to } });
      await settle();
    });
    await submit();
    await submit();
  };
  return { container, button, click, submit, again, sendWithStreet };
}

it('the same delivery window sent again in the other language is the same request', async () => {
  const { language, store } = h;
  h.store = {
    ...store,
    store: {
      ...store.store,
      settings: {
        checkoutDelivery: {
          note: { enabled: false, text: '', textAr: '' },
          // starts at midnight: closed for today at any hour, so always tomorrow's window
          windows: {
            enabled: true,
            items: [{ id: 'w1', label: 'Evening', labelAr: 'مساءً', start: '00:00', end: '23:00' }],
          },
        },
      },
    },
  } as never;
  try {
    h.createOrder.mockResolvedValueOnce(noAnswer).mockResolvedValueOnce(placed);
    const page = await openPage();
    await page.submit();
    await page.click(/Evening/);
    await page.submit();
    expect(h.createOrder).toHaveBeenCalledTimes(1);

    h.language = {
      ...language,
      language: 'ar',
      isRtl: true,
      direction: 'rtl',
      t: ((en: string, ar?: string) => ar ?? en) as never,
    };
    await page.again();
    await page.submit();
    expect(h.createOrder).toHaveBeenCalledTimes(2);
    const [first, second] = h.createOrder.mock.calls;
    expect(first![0].notes).toContain('Delivery: Tomorrow, Evening');
    expect(second![0].notes).toBe(first![0].notes);
    expect(second![1]).toEqual(first![1]);
  } finally {
    h.language = language;
    h.store = store;
  }
});

it.each([
  ['ring twice', { notes: 'ring twice', customerNotes: 'ring twice' }],
  ['  ', { notes: '  ' }],
])('the typed note %j is also sent alone, a blank one is not', async (notes, sent) => {
  sessionStorage.setItem('force-checkout-form-s1', JSON.stringify({ ...form, notes }));
  h.createOrder.mockResolvedValueOnce(placed);
  const page = await openPage();
  await page.submit();
  await page.submit();
  const order = h.createOrder.mock.calls[0]![0];
  expect(order).toMatchObject(sent);
  expect('customerNotes' in order).toBe('customerNotes' in sent);
});

it('a failed finish keeps the first order and its button on the page, although the cart is empty by now', async () => {
  const { cart } = h;
  try {
    h.createOrder.mockResolvedValueOnce(noAnswer).mockResolvedValueOnce(changed);
    const page = await openPage();
    await page.submit();
    await page.submit();
    await page.sendWithStreet('Street 9', 'Street 77');

    h.cart = { ...cart, items: [], itemCount: 0, subtotal: 0, total: 0 };
    await page.again();
    let answer!: (a: unknown) => void;
    h.createOrder.mockReturnValueOnce(new Promise(r => (answer = r)));
    await page.click(/Finish the first order/);
    expect(page.container.querySelector('#checkout-shipping-form')).not.toBeNull(); // while it is on its way
    await act(async () => {
      answer(noAnswer);
      await settle();
    });
    expect(page.container.querySelector('#checkout-shipping-form')).not.toBeNull();

    h.createOrder.mockResolvedValueOnce(placed);
    await page.click(/Finish the first order/);
    const calls = h.createOrder.mock.calls;
    expect(calls).toHaveLength(4);
    expect(calls[3]).toEqual(calls[0]);
    expect(h.push).toHaveBeenCalledWith(expect.stringContaining('/checkout/success?orderId=o1'));
  } finally {
    h.cart = cart;
  }
});

it('two attempts without an answer: when the first is not the order that exists, the page offers the second', async () => {
  h.createOrder
    .mockResolvedValueOnce(noAnswer)
    .mockResolvedValueOnce(noAnswer)
    .mockResolvedValueOnce(changed) // the third request
    .mockResolvedValueOnce(changed) // finishing the first attempt: the server refuses, it was the second that arrived
    .mockResolvedValueOnce(placed);
  const page = await openPage();
  await page.submit();
  await page.submit();
  await page.sendWithStreet('Street 9', 'Street 77');
  await page.sendWithStreet('Street 77', 'Street 88');
  const shown = () =>
    page.container.querySelector('[data-testid="first-order-details"]')!.textContent;
  expect(shown()).toContain('Street 9');
  await page.click(/Finish the first order/);
  expect(h.push).not.toHaveBeenCalled();
  expect(shown()).toContain('Street 77');
  await page.click(/Finish the first order/);
  const calls = h.createOrder.mock.calls;
  expect(calls).toHaveLength(5);
  expect(calls[4]).toEqual(calls[1]);
  expect(h.push).toHaveBeenCalledWith(expect.stringContaining('/checkout/success?orderId=o1'));
});
