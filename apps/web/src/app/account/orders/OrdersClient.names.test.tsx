// @vitest-environment jsdom
/** The order list names a product in the page's language, as the order page does. Live 2026-12-22: Arabic list, English names. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import React from 'react';
import { render, cleanup, waitFor } from '@testing-library/react';

let lang: 'ar' | 'en' = 'ar';
const order = {
  id: 'o1',
  orderNumber: 'ORD-1',
  status: 'pending',
  total: 100,
  createdAt: '2026-12-22T00:00:00Z',
  items: [
    {
      id: 'i1',
      productId: 'p1',
      quantity: 1,
      price: 100,
      productName: 'Calm Rings Bracelet',
      product: { name: 'Calm Rings Bracelet', nameAr: 'إسورة الحلقات الهادية' },
    },
  ],
};
const orders = vi.fn(async () => ({ success: true, data: { orders: [order] } }));
vi.mock('../../../contexts/AuthContext', () => ({
  useAuth: () => ({ isAuthenticated: true, isLoading: false }),
}));
vi.mock('@/lib/api', () => ({ api: { getOrders: () => orders(), get: vi.fn() } }));
vi.mock('../../../contexts/StoreContext', () => ({
  useStore: () => ({ store: { id: 's' } }),
  useStoreUrl: () => (p: string) => p,
}));
vi.mock('../../../contexts/LanguageContext', () => ({
  useLanguage: () => ({ t: (en: string, ar: string) => (lang === 'ar' ? ar : en), language: lang }),
}));
vi.mock('../../../hooks/useLocalePrice', () => ({
  useLocalePrice: () => (n: number) => String(n),
}));
vi.mock('../../../components/StoreLink', () => ({
  default: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}));
vi.mock('next/image', () => ({ default: () => null }));
vi.mock('@/lib/format-date', () => ({ formatDate: () => '' }));
vi.mock('@/lib/order-labels', () => ({ orderStatusLabel: () => '' }));
import OrdersClient from './OrdersClient';

afterEach(cleanup);

describe('account orders list: product names follow the page language', () => {
  it.each([
    ['ar', 'إسورة الحلقات الهادية', 'Calm Rings Bracelet'],
    ['en', 'Calm Rings Bracelet', 'إسورة الحلقات الهادية'],
  ] as const)('%s', async (l, shown, hidden) => {
    lang = l;
    const { container } = render(<OrdersClient />);
    await waitFor(() => expect(container.textContent).toContain(shown));
    expect(container.textContent).not.toContain(hidden);
  });
});
