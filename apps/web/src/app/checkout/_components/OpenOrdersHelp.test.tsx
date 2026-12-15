// @vitest-environment jsdom
/**
 * The limit on open unpaid orders, said in time and with a way forward. A guest triggers no lookup at all: the page must
 * never tell whoever types a phone number anything about that person's orders.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({
  getOrders: vi.fn(),
  store: { whatsapp: '01000000000', phone: '01000000001', email: 'shop@shop.test' } as Record<
    string,
    string | undefined
  >,
}));
vi.mock('../../../lib/api', () => ({ api: { getOrders: h.getOrders } }));
vi.mock('../../../contexts/StoreContext', () => ({
  useStore: () => ({ store: h.store }),
  useStoreUrl: () => (p: string) => p,
}));
vi.mock('../../../contexts/LanguageContext', () => ({
  useLanguage: () => ({ language: 'en', isRtl: false, t: (en: string) => en }),
  translations: new Proxy({}, { get: (_t, k) => String(k) }),
}));
vi.mock('../../../components/StoreLink', () => ({
  StoreAnchor: () => null,
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('next/image', () => ({ default: () => null }));

import PaymentStep from '../PaymentStep';
import { countOpenOrders, tooManyOpenOrdersCopy } from '../_lib/checkoutErrors';
import { OpenOrdersNextSteps, OpenOrdersNotice } from './OpenOrdersHelp';

const open = { status: 'pending', paymentStatus: 'unpaid' };
const waiting = { status: 'awaiting_payment_confirmation', paymentStatus: 'unpaid' };

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('open orders at checkout', () => {
  it('counts only orders that still wait for the shop or the money', () => {
    expect(
      countOpenOrders([
        open,
        waiting,
        { status: 'confirmed', paymentStatus: 'unpaid' },
        { status: 'pending', paymentStatus: 'paid' },
        { status: 'cancelled', paymentStatus: 'unpaid' },
      ])
    ).toBe(2);
    expect(countOpenOrders(undefined)).toBe(0);
  });

  it('a guest: nothing is looked up and nothing is shown', async () => {
    render(<OpenOrdersNotice signedIn={false} />);
    await Promise.resolve();
    expect(h.getOrders).not.toHaveBeenCalled();
    expect(screen.queryByTestId('open-orders-notice')).toBeNull();
  });

  it('a signed-in shopper with two open orders is told before the form', async () => {
    h.getOrders.mockResolvedValue({ success: true, data: { orders: [open, waiting] } });
    render(<OpenOrdersNotice signedIn />);
    expect((await screen.findByTestId('open-orders-notice')).textContent).toContain(
      '2 open orders'
    );
    expect(screen.getByText('See my orders').getAttribute('href')).toBe('/account/orders');
  });

  it('counts an open order behind a full page of newer ones', async () => {
    h.getOrders.mockImplementation(async ({ page }: { page: number }) => ({
      success: true,
      data: { orders: page === 1 ? [open] : [waiting], meta: { totalPages: 2 } },
    }));
    render(<OpenOrdersNotice signedIn />);
    expect((await screen.findByTestId('open-orders-notice')).textContent).toContain(
      '2 open orders'
    );
    expect(h.getOrders).toHaveBeenCalledTimes(2);
  });

  it('stops after four pages for a shopper with a very long history', async () => {
    h.getOrders.mockImplementation(async () => ({
      success: true,
      data: { orders: [open], meta: { totalPages: 40 } },
    }));
    render(<OpenOrdersNotice signedIn />);
    await screen.findByTestId('open-orders-notice');
    expect(h.getOrders).toHaveBeenCalledTimes(4);
  });

  it('one open order, or a failed read, shows nothing', async () => {
    h.getOrders.mockResolvedValueOnce({ success: true, data: { orders: [open] } });
    const first = render(<OpenOrdersNotice signedIn />);
    await waitFor(() => expect(h.getOrders).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('open-orders-notice')).toBeNull();
    first.unmount();
    h.getOrders.mockRejectedValueOnce(new Error('offline'));
    render(<OpenOrdersNotice signedIn />);
    await waitFor(() => expect(h.getOrders).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId('open-orders-notice')).toBeNull();
  });

  it('the late refusal names the next step and gives a guest the shop, not an account link', () => {
    const en = tooManyOpenOrdersCopy('TOO_MANY_OPEN_HOLDS', e => e);
    expect(en).toContain('was not placed');
    expect(en).toContain('Contact the shop');
    expect(tooManyOpenOrdersCopy('OTHER', e => e)).toBeNull();
    render(<OpenOrdersNextSteps signedIn={false} />);
    expect(screen.queryByText('See my orders')).toBeNull();
    expect(screen.getByText('Message the shop on WhatsApp').getAttribute('href')).toContain(
      'https://wa.me/20'
    );
    expect(screen.getByText('Call the shop').getAttribute('href')).toBe('tel:01000000001');
  });
});

describe('the last checkout button says what it does', () => {
  it.each([
    ['cod', 'Place order · 560'],
    ['instapay', 'Place order · 560'],
    ['paymob', 'Pay 560'],
  ])('%s: %s', (provider, label) => {
    render(
      <PaymentStep
        formData={{ firstName: 'Mona', lastName: 'Test', phone: '01000000000' } as never}
        onEditShipping={() => {}}
        paymentProviders={[]}
        selectedProvider={provider}
        onSelectProvider={() => {}}
        isProcessing={false}
        total={56000}
        formatPrice={n => String(n / 100)}
      />
    );
    expect(screen.getByRole('button', { name: label })).toBeTruthy();
  });
});
