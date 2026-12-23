// @vitest-environment jsdom
/**
 * A payment the provider refused keeps the cart, and Retry pays the SAME order: it never places a second one. The cart is
 * emptied only when the order is paid, cash on delivery, or waiting for a confirmation.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';

const h = vi.hoisted(() => ({
  query: 'orderId=o1',
  status: 'failed' as string,
  clearCart: vi.fn(),
  post: vi.fn(),
  createOrder: vi.fn(),
  payments: [] as Array<Record<string, string>>,
}));
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(h.query),
  useRouter: () => ({ push: () => {} }),
}));
vi.mock('next/link', () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('@ebda/ui', () => ({
  Button: ({ children, onClick }: { children: React.ReactNode; onClick?: () => void }) => (
    <button onClick={onClick}>{children}</button>
  ),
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
vi.mock('../../../contexts/StoreContext', () => {
  const store = { id: 's1', name: 'S', timezone: 'Africa/Cairo', theme: {} };
  return { useStore: () => ({ store }), useStoreUrl: () => (p: string) => p };
});
vi.mock('../../../contexts/CartContext', () => ({ useCart: () => ({ clearCart: h.clearCart }) }));
vi.mock('../../../components/MarketingPixels', () => ({ trackPurchase: () => {} }));
vi.mock('../../../lib/purchase-pixel-guard', () => ({ firePurchasePixelOnce: () => {} }));
vi.mock('../../../hooks/useLastListing', () => ({ useLastListing: () => '/products' }));
vi.mock('../../../contexts/LanguageContext', () => {
  const t = (_en: string, ar: string) => ar;
  return { useLanguage: () => ({ language: 'ar', isRtl: true, t }) };
});
vi.mock('../../../components/commerce/ReceiptPrinter', () => ({ ReceiptPrinter: () => null }));
vi.mock('@/lib/api', () => ({
  api: {
    getOrder: async () => ({
      success: true,
      data: {
        order: {
          id: 'o1',
          orderNumber: '1001',
          total: 25000,
          paymentStatus: h.status,
          items: [],
          shippingAddress: { city: 'المعادي', state: 'القاهرة' },
          payments: h.payments,
        },
      },
    }),
    verifyOrderPayment: async () => ({ success: true, data: { paymentStatus: h.status } }),
    post: h.post,
    createOrder: h.createOrder,
  },
}));

import SuccessClient from './SuccessClient';

const settle = () =>
  act(async () => {
    await new Promise(r => setTimeout(r, 20));
  });

beforeEach(() => {
  h.query = 'orderId=o1';
  h.status = 'failed';
  h.payments = [{ provider: 'paymob', method: 'card', status: 'failed', createdAt: '2026-01-01' }];
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('a refused payment', () => {
  it('says the payment did not complete and keeps the cart', async () => {
    render(<SuccessClient />);
    await screen.findByText('الدفع مكملش');
    await settle();
    expect(h.clearCart).not.toHaveBeenCalled();
  });

  it('Retry opens payment for the same order, with the method already chosen', async () => {
    h.post.mockResolvedValue({ success: false, error: { code: 'NETWORK_ERROR' } });
    render(<SuccessClient />);
    fireEvent.click(await screen.findByText('إعادة محاولة الدفع'));
    await settle();
    expect(h.createOrder).not.toHaveBeenCalled();
    expect(h.post).toHaveBeenCalledWith(
      '/payments/create',
      expect.objectContaining({ orderId: 'o1', provider: 'paymob', method: 'card' })
    );
  });

  it("on a guest's copy, which has no dates, Retry takes the last payment listed", async () => {
    h.payments = [
      { provider: 'kashier', method: 'card' },
      { provider: 'paymob', method: 'wallet' },
    ];
    h.post.mockResolvedValue({ success: false, error: { code: 'NETWORK_ERROR' } });
    render(<SuccessClient />);
    fireEvent.click(await screen.findByText('إعادة محاولة الدفع'));
    await settle();
    expect(h.post).toHaveBeenCalledWith(
      '/payments/create',
      expect.objectContaining({ provider: 'paymob', method: 'wallet' })
    );
  });

  it('shows where the order goes before it is paid again', async () => {
    render(<SuccessClient />);
    expect((await screen.findByTestId('order-to-pay-address')).textContent).toContain('المعادي');
  });
});

describe('when the cart is emptied', () => {
  it.each([
    ['paid', 'orderId=o1', 'paid'],
    ['cash on delivery', 'orderId=o1&cod=1', 'unpaid'],
    ['an InstaPay transfer waiting for the store', 'orderId=o1&instapay=1', 'unpaid'],
    ['a Fawry code waiting to be paid', 'orderId=o1&ref=123456', 'unpaid'],
    ['a card payment still waiting for an answer', 'orderId=o1', 'unpaid'],
  ])('%s', async (_name, query, status) => {
    h.query = query;
    h.status = status;
    render(<SuccessClient />);
    await settle();
    expect(h.clearCart).toHaveBeenCalled();
  });

  it('not on a bare visit with no order', async () => {
    h.query = '';
    render(<SuccessClient />);
    await settle();
    expect(h.clearCart).not.toHaveBeenCalled();
  });
});
