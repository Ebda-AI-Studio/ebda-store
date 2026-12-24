// @vitest-environment jsdom
/** RETURNS-LIST-1222, same class: the invoice download names the shop, or the API answers 400 STORE_NOT_RESOLVED. */
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import OrderDetailClient from './OrderDetailClient';

const { getOrder } = vi.hoisted(() => ({ getOrder: vi.fn() }));
vi.mock('@/lib/api', () => ({ api: { getOrder }, API_URL: '/api/v1' }));
vi.mock('next/navigation', async () => {
  const params = { id: 'o1' };
  return (await import('../../test-navigation')).navigationMock({ useParams: () => params });
});
vi.mock('next/image', () => ({ default: () => null }));
vi.mock('../../../../contexts/LanguageContext', () => ({
  useLanguage: () => ({ language: 'en', t: (en: string) => en }),
  translations: {},
}));
vi.mock('../../../../contexts/StoreContext', () => ({
  useStoreUrl: () => (path: string) => path,
  useStore: () => ({ store: { id: 'store-1', timezone: 'Africa/Cairo', theme: {} } }),
}));
vi.mock('../../../../hooks/useLocalePrice', () => ({
  useLocalePrice: () => (amount: number) => `EGP ${amount}`,
}));
vi.mock('../../../../components/StoreLink', () => ({ default: () => null }));
vi.mock('../../../../components/commerce/ReorderOrderButton', () => ({
  ReorderOrderButton: () => null,
}));
vi.mock('../../../../templates/shared/WaMeButtons', () => ({
  WaMeOrderQuestionButton: () => null,
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('asks for the invoice with the shop of the order', async () => {
  getOrder.mockResolvedValue({
    success: true,
    data: {
      order: {
        id: 'o1',
        storeId: 'store-1',
        orderNumber: '1',
        status: 'delivered',
        paymentStatus: 'paid',
        shippingAddress: {},
        createdAt: '2026-12-21T10:00:00Z',
        subtotal: 173,
        total: 173,
        shipping: 0,
        tax: 0,
        discount: 0,
        couponDiscount: 0,
        items: [],
        payments: [{ id: 'p1', provider: 'paymob', method: 'card', status: 'paid', amount: 173 }],
      },
    },
  });
  const fetchMock = vi.fn<typeof fetch>(async () => new Response('no', { status: 500 }));
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('alert', vi.fn());
  render(<OrderDetailClient />);
  fireEvent.click(await screen.findByRole('button', { name: 'Download Invoice' }));
  const invoice = () => fetchMock.mock.calls.find(c => String(c[0]).endsWith('/invoice'));
  await waitFor(() => expect(invoice()).toBeTruthy());
  const [url, init] = invoice()!;
  expect(url).toBe('/api/v1/public/orders/o1/invoice');
  expect(new Headers(init?.headers).get('X-Store-ID')).toBe('store-1');
});
