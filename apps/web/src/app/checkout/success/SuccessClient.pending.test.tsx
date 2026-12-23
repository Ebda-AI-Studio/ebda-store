// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, cleanup, waitFor, act } from '@testing-library/react';
import { rememberPendingOrder, recallPendingOrder } from '../_lib/pendingOrder';
import { forgetCheckoutOnSignOut } from '../_lib/savedCheckout';

// A payment the gateway has not answered yet. The API's callback knows only the gateway's transaction number, which can be
// guessed, so the address never names an order: the browser that placed it remembers which one it was.

let params = new URLSearchParams();
vi.mock('next/navigation', () => ({ useSearchParams: () => params }));
vi.mock('next/link', () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('@ebda/ui', () => ({
  Button: ({ children }: { children: React.ReactNode }) => <button>{children}</button>,
}));
vi.mock('../../../components', () => ({
  MinimalChrome: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock('../../../templates/shared/WaMeButtons', () => ({
  WaMeCodConfirmButton: () => null,
  useOrderQuestionHref: () => null,
}));
vi.mock('../../../components/commerce/DeliveryChip', () => ({ useDeliveryWindow: () => null }));
vi.mock('./InstapayCard', () => ({ InstapayCard: () => null }));
vi.mock('./FawryReferenceCard', () => ({ FawryReferenceCard: () => null }));
vi.mock('../../../contexts/StoreContext', () => ({
  useStore: () => ({ store: { id: 's1', name: 'S', timezone: 'Africa/Cairo', theme: {} } }),
  useStoreUrl: () => (p: string) => p,
}));
vi.mock('../../../contexts/CartContext', () => ({ useCart: () => ({ clearCart: () => {} }) }));
vi.mock('../../../components/MarketingPixels', () => ({ trackPurchase: () => {} }));
vi.mock('../../../lib/purchase-pixel-guard', () => ({ firePurchasePixelOnce: () => {} }));
vi.mock('../../../hooks/useLastListing', () => ({ useLastListing: () => '/products' }));
vi.mock('../../../contexts/LanguageContext', () => ({
  useLanguage: () => ({ language: 'en', isRtl: false, t: (en: string) => en }),
}));
vi.mock('../../../components/commerce/ReceiptPrinter', () => ({
  ReceiptPrinter: ({ order }: { order: { orderNumber: string } | null }) => (
    <div data-testid="receipt">{order?.orderNumber}</div>
  ),
}));
let signedIn = false;
vi.mock('../../../contexts/AuthContext', () => ({
  useOptionalAuth: () => ({ isAuthenticated: signedIn }),
}));
const getOrder = vi.fn();
const verifyOrderPayment = vi.fn();
vi.mock('@/lib/api', () => ({
  api: {
    getOrder: (...a: unknown[]) => getOrder(...a),
    verifyOrderPayment: (...a: unknown[]) => verifyOrderPayment(...a),
  },
}));

import SuccessClient from './SuccessClient';

const order = {
  id: 'o1',
  orderNumber: '1043',
  status: 'pending',
  paymentStatus: 'unpaid',
  total: 1000,
  items: [],
  shippingAddress: {},
  createdAt: '2026-10-15T10:00:00Z',
};
const WAIT =
  "We are still waiting for the payment company. Please don't pay again for now. If this doesn't change, contact the store.";
const CONFIRMED = 'Your payment is confirmed and the store has your order.';
const answer = (paymentStatus: string) => ({ success: true, data: { paymentStatus } });

beforeEach(() => {
  signedIn = false;
  params = new URLSearchParams('state=pending&transaction=123456');
  window.localStorage.clear();
  getOrder.mockReset().mockResolvedValue({ success: true, data: { order } });
  verifyOrderPayment.mockReset().mockResolvedValue(answer('unpaid'));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('success page for a payment still waiting', () => {
  it('says it is not confirmed, not to pay again, and shows the order number', async () => {
    rememberPendingOrder('s1', 'o1', '123456');
    render(<SuccessClient />);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Payment not confirmed yet');
    expect(screen.getByText(WAIT)).toBeTruthy();
    await waitFor(() => expect(screen.getByText('1043')).toBeTruthy());
    expect(getOrder).toHaveBeenCalledWith('o1');
    expect(screen.queryByText(CONFIRMED)).toBeNull();
  });

  it('asks again and shows the final answer when the gateway has it', async () => {
    vi.useFakeTimers();
    rememberPendingOrder('s1', 'o1', '123456');
    verifyOrderPayment.mockResolvedValueOnce(answer('unpaid')).mockResolvedValue(answer('paid'));
    render(<SuccessClient />);
    await act(async () => void (await vi.advanceTimersByTimeAsync(0)));
    expect(screen.getByText(WAIT)).toBeTruthy();
    await act(async () => void (await vi.advanceTimersByTimeAsync(5_000)));
    expect(screen.getByText(CONFIRMED)).toBeTruthy();
    await act(async () => void (await vi.advanceTimersByTimeAsync(200_000)));
    expect(verifyOrderPayment).toHaveBeenCalledTimes(2);
  });

  it('stops asking after a few tries', async () => {
    vi.useFakeTimers();
    rememberPendingOrder('s1', 'o1', '123456');
    render(<SuccessClient />);
    await act(async () => void (await vi.advanceTimersByTimeAsync(600_000)));
    expect(verifyOrderPayment).toHaveBeenCalledTimes(5);
    expect(screen.getByText(WAIT)).toBeTruthy();
  });

  it('in a browser that did not place an order it reads no order at all', async () => {
    render(<SuccessClient />);
    await waitFor(() => expect(screen.getByText(WAIT)).toBeTruthy());
    expect(getOrder).not.toHaveBeenCalled();
    expect(verifyOrderPayment).not.toHaveBeenCalled();
  });

  it('with no order in this browser a guest is told of no order and sent to no sign-in page', async () => {
    render(<SuccessClient />);
    await waitFor(() => expect(screen.getByText(WAIT)).toBeTruthy());
    expect(screen.queryByText(/Your order has been received/)).toBeNull();
    expect(screen.queryByText('View order status')).toBeNull();
    expect(screen.getByText('Contact support').closest('a')?.getAttribute('href')).toBe('/contact');
  });

  it('with no order in this browser a signed-in shopper can still open their orders', async () => {
    signedIn = true;
    render(<SuccessClient />);
    await waitFor(() => expect(screen.getByText(WAIT)).toBeTruthy());
    expect(screen.queryByText(/Your order has been received/)).toBeNull();
    const link = screen.getByText('View order status').closest('a');
    expect(link?.getAttribute('href')).toBe('/account/orders');
  });

  it('two payments under way (two tabs): the older one comes back and is asked about, never the newer', async () => {
    rememberPendingOrder('s1', 'o1', '123456');
    rememberPendingOrder('s1', 'o2', '999999');
    render(<SuccessClient />);
    await waitFor(() => expect(getOrder).toHaveBeenCalledWith('o1'));
    expect(verifyOrderPayment).toHaveBeenCalledWith('o1', undefined);
    expect(getOrder).not.toHaveBeenCalledWith('o2');
    expect(verifyOrderPayment).not.toHaveBeenCalledWith('o2', undefined);
  });

  it('an answered payment is forgotten and the other one is kept', async () => {
    rememberPendingOrder('s1', 'o1', '123456');
    rememberPendingOrder('s1', 'o2', '999999');
    verifyOrderPayment.mockResolvedValue(answer('paid'));
    render(<SuccessClient />);
    await waitFor(() => expect(recallPendingOrder('s1', '123456')).toBeNull());
    expect(recallPendingOrder('s1', '999999')).toBe('o2');
  });

  it('keeps the last five, and drops one after its own two hours', () => {
    vi.useFakeTimers();
    for (let i = 1; i <= 6; i++) rememberPendingOrder('s1', `o${i}`, `t${i}`);
    expect(recallPendingOrder('s1', 't1')).toBeNull();
    expect(recallPendingOrder('s1', 't2')).toBe('o2');
    vi.advanceTimersByTime(90 * 60 * 1000);
    rememberPendingOrder('s1', 'o7', 't7');
    vi.advanceTimersByTime(45 * 60 * 1000);
    expect(recallPendingOrder('s1', 't6')).toBeNull();
    expect(recallPendingOrder('s1', 't7')).toBe('o7');
  });

  it('the ring turns while it is asking and stops when it stops asking', async () => {
    getOrder.mockRejectedValue(new Error('network'));
    vi.useFakeTimers();
    rememberPendingOrder('s1', 'o1', '123456');
    render(<SuccessClient />);
    const ring = () => screen.getByTestId('success-hero-icon').innerHTML;
    await act(async () => void (await vi.advanceTimersByTimeAsync(0)));
    expect(ring()).toContain('animate-spin');
    await act(async () => void (await vi.advanceTimersByTimeAsync(600_000)));
    expect(ring()).not.toContain('animate-spin');
    expect(screen.getByTestId('success-waiting-clock')).toBeTruthy();
  });

  it('with no order to ask about the ring does not turn', async () => {
    render(<SuccessClient />);
    await act(async () => {});
    expect(screen.getByTestId('success-hero-icon').innerHTML).not.toContain('animate-spin');
  });

  it('forgets the order once the answer is final, and keeps showing it on this page', async () => {
    rememberPendingOrder('s1', 'o1', '123456');
    verifyOrderPayment.mockResolvedValue(answer('paid'));
    render(<SuccessClient />);
    await waitFor(() => expect(screen.getByText(CONFIRMED)).toBeTruthy());
    expect(screen.getByText('1043')).toBeTruthy();
    expect(recallPendingOrder('s1', '123456')).toBeNull();
  });

  it.each(['paid', 'failed'])(
    'once the answer is %s, a reload asks about that order instead of saying "not confirmed"',
    async status => {
      window.history.replaceState(null, '', '/checkout/success?state=pending&transaction=123456');
      rememberPendingOrder('s1', 'o1', '123456');
      verifyOrderPayment.mockResolvedValue(answer(status));
      render(<SuccessClient />);
      await waitFor(() => expect(window.location.search).toBe('?orderId=o1'));
      cleanup();

      params = new URLSearchParams(window.location.search);
      verifyOrderPayment.mockClear();
      render(<SuccessClient />);
      await waitFor(() => expect(verifyOrderPayment).toHaveBeenCalledWith('o1', undefined));
      await act(async () => {});
      expect(screen.queryByText(WAIT)).toBeNull();
    }
  );

  it('leaves the waiting address before it forgets the order, so a stop between the two loses nothing', async () => {
    window.history.replaceState(null, '', '/checkout/success?state=pending&transaction=123456');
    rememberPendingOrder('s1', 'o1', '123456');
    verifyOrderPayment.mockResolvedValue(answer('paid'));
    const real = window.history.replaceState.bind(window.history);
    const keptWhenLeaving: Array<string | null> = [];
    const spy = vi.spyOn(window.history, 'replaceState').mockImplementation((...a) => {
      keptWhenLeaving.push(recallPendingOrder('s1', '123456'));
      real(...a);
    });
    render(<SuccessClient />);
    await waitFor(() => expect(window.location.search).toBe('?orderId=o1'));
    expect(keptWhenLeaving).toEqual(['o1']);
    spy.mockRestore();
  });

  it('keeps the waiting address while there is no final answer', async () => {
    window.history.replaceState(null, '', '/checkout/success?state=pending&transaction=123456');
    rememberPendingOrder('s1', 'o1', '123456');
    render(<SuccessClient />);
    await waitFor(() => expect(screen.getByText('1043')).toBeTruthy());
    expect(window.location.search).toBe('?state=pending&transaction=123456');
  });

  it('forgets the order after two hours, on sign out, and for another shop', () => {
    vi.useFakeTimers();
    for (const forget of [
      () => vi.advanceTimersByTime(2 * 60 * 60 * 1000 + 1),
      () => forgetCheckoutOnSignOut('s1'),
      () => {
        window.localStorage.clear();
        rememberPendingOrder('s2', 'o1', '123456');
      },
    ]) {
      rememberPendingOrder('s1', 'o1', '123456');
      forget();
      render(<SuccessClient />);
      cleanup();
    }
    expect(getOrder).not.toHaveBeenCalled();
  });

  it('never shows "paid" from the address', async () => {
    params = new URLSearchParams('transaction=123456&state=paid&paid=1');
    render(<SuccessClient />);
    await act(async () => {});
    expect(screen.queryByText(CONFIRMED)).toBeNull();
  });
});
