// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, cleanup, waitFor } from '@testing-library/react';

// The success page around the receipt (Task 10 fix round 1): while the receipt
// printer renders, it owns the confirmation, so the hero icon and the COD banner
// step aside; when the order cannot be loaded there is no receipt, and they return.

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
  useStore: () => ({ store: { name: 'S', timezone: 'Africa/Cairo', theme: {} } }),
  useStoreUrl: () => (p: string) => p,
}));
vi.mock('../../../contexts/CartContext', () => ({ useCart: () => ({ clearCart: () => {} }) }));
vi.mock('../../../components/MarketingPixels', () => ({ trackPurchase: () => {} }));
vi.mock('../../../lib/purchase-pixel-guard', () => ({ firePurchasePixelOnce: () => {} }));
vi.mock('../../../hooks/useLastListing', () => ({ useLastListing: () => '/products' }));
vi.mock('../../../contexts/LanguageContext', () => ({
  useLanguage: () => ({ language: 'ar', isRtl: true, t: (_en: string, ar: string) => ar }),
}));
vi.mock('../../../components/commerce/ReceiptPrinter', () => ({
  ReceiptPrinter: ({ order, loading }: { order: unknown; loading: boolean }) => (
    <div data-testid="receipt" data-loading={String(loading)} data-has-order={String(!!order)} />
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

beforeEach(() => {
  signedIn = false;
  params = new URLSearchParams('orderId=o1&cod=1');
  getOrder.mockReset();
  verifyOrderPayment.mockReset();
});
afterEach(cleanup);

describe('the page says "payment confirmed" only after the provider said paid (PAID-MAIL-1)', () => {
  const CONFIRMED = 'دفعتك اتأكدت وطلبك عند المتجر.';

  it('while the payment is being checked it says so, and confirms only once it is paid', async () => {
    params = new URLSearchParams('orderId=o1');
    getOrder.mockResolvedValue({ success: true, data: { order } });
    let answer: (v: unknown) => void = () => {};
    verifyOrderPayment.mockReturnValue(new Promise(r => (answer = r)));
    render(<SuccessClient />);
    expect(screen.queryByText(CONFIRMED)).toBeNull();
    expect(screen.getByText('بنراجع دفعتك دلوقتي.')).toBeTruthy();
    answer({ success: true, data: { paymentStatus: 'paid' } });
    await waitFor(() => expect(screen.getByText(CONFIRMED)).toBeTruthy());
  });

  it('opened without an order it claims nothing about the money, and sends a guest to the store', async () => {
    params = new URLSearchParams('');
    render(<SuccessClient />);
    await waitFor(() =>
      expect(screen.getByText('عشان تطمّن على طلبك ودفعتك، كلّم المتجر.')).toBeTruthy()
    );
    expect(screen.queryByText(CONFIRMED)).toBeNull();
  });
});

describe('SuccessClient hero vs receipt', () => {
  it('receipt renders: no hero icon, no duplicated COD banner; title and sub-copy stay', async () => {
    getOrder.mockResolvedValue({ success: true, data: { order } });
    render(<SuccessClient />);
    await waitFor(() =>
      expect(screen.getByTestId('receipt').getAttribute('data-has-order')).toBe('true')
    );
    expect(screen.queryByTestId('success-hero-icon')).toBeNull();
    expect(screen.queryByTestId('success-cod-banner')).toBeNull();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('شكراً لطلبك!');
    expect(screen.getByText('طلبك اتسجل. جهّز المبلغ لما الطلب يوصلك.')).toBeTruthy();
  });

  it('STORE-QA-41: a guest with a signed status token is sent to /o/<token>, not the login wall', async () => {
    getOrder.mockResolvedValue({ success: true, data: { order, statusToken: 'sid.oid.123.sig' } });
    render(<SuccessClient />);
    await waitFor(() =>
      expect(screen.getByTestId('receipt').getAttribute('data-has-order')).toBe('true')
    );
    const link = screen.getByText(/View order status|عرض حالة الطلب/).closest('a');
    expect(link?.getAttribute('href')).toContain('/o/sid.oid.123.sig');
    expect(link?.getAttribute('href')).not.toContain('/account/orders');
    // the next steps are on the page and carry the same order link, to keep without an account or an email
    const next = screen.getByTestId('what-happens-next');
    expect(next.querySelector('a[href="/o/sid.oid.123.sig"]')).toBeTruthy();
    expect(next.textContent).toContain('انسخ لينك الطلب');
  });

  it('a guest with no status link is offered no link that ends at sign-in', async () => {
    getOrder.mockResolvedValue({ success: true, data: { order } });
    render(<SuccessClient />);
    await waitFor(() =>
      expect(screen.getByTestId('receipt').getAttribute('data-has-order')).toBe('true')
    );
    expect(screen.queryByText(/View order status|عرض حالة الطلب/)).toBeNull();
  });

  it('a signed-in customer (no token) keeps /account/orders', async () => {
    signedIn = true;
    getOrder.mockResolvedValue({ success: true, data: { order } });
    render(<SuccessClient />);
    await waitFor(() =>
      expect(screen.getByTestId('receipt').getAttribute('data-has-order')).toBe('true')
    );
    const link = screen.getByText(/View order status|عرض حالة الطلب/).closest('a');
    expect(link?.getAttribute('href')).toContain('/account/orders');
  });

  it('while the order loads the printer is up and the hero stays hidden', () => {
    getOrder.mockReturnValue(new Promise(() => {}));
    render(<SuccessClient />);
    expect(screen.getByTestId('receipt').getAttribute('data-loading')).toBe('true');
    expect(screen.queryByTestId('success-hero-icon')).toBeNull();
    expect(screen.queryByTestId('success-cod-banner')).toBeNull();
    // the next steps wait for the receipt's height and the order link: they never jump
    expect(screen.queryByTestId('what-happens-next')).toBeNull();
  });

  it('order fails to load: no receipt, so the hero icon and COD banner come back', async () => {
    getOrder.mockRejectedValue(new Error('network'));
    render(<SuccessClient />);
    await waitFor(() => expect(screen.getByTestId('success-hero-icon')).toBeTruthy());
    expect(screen.queryByTestId('receipt')).toBeNull();
    expect(screen.getByTestId('success-cod-banner')).toBeTruthy();
    // a guest has no account to be sent to
    expect(screen.getByText('طلبك وصلنا. لو عندك سؤال عنه، كلّم المتجر.')).toBeTruthy();
  });

  it('order fails to load: a signed-in shopper is still pointed at their account', async () => {
    signedIn = true;
    getOrder.mockRejectedValue(new Error('network'));
    render(<SuccessClient />);
    await waitFor(() =>
      expect(screen.getByText('طلبك وصلنا. تقدر تتابع حالته في أي وقت من حسابك.')).toBeTruthy()
    );
  });
});

// IA-14: the two stacked actions measured 280 and 320px wide. They share one width.
describe('success actions share one width (IA-14)', () => {
  it('each action link and its button fill a fixed-width slot', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const src = readFileSync(join(__dirname, 'SuccessClient.tsx'), 'utf8');
    const actions = src.slice(src.indexOf('data-success-actions'));
    const links = [
      ...actions
        .slice(0, actions.indexOf('</div>'))
        .matchAll(/<(?:Link|RetryPaymentButton)\b[^>]*>/g),
    ];
    expect(links.length).toBe(3);
    for (const l of links) expect(l[0]).toMatch(/className="w-full sm:w-64"/);
    const buttons = [...actions.slice(0, actions.indexOf('</div>')).matchAll(/<Button\b[^>]*>/g)];
    for (const b of buttons) expect(b[0]).toMatch(/className="w-full"/);
  });
});
