// @vitest-environment jsdom
/** A shopper with many orders can reach the older ones. */
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const getOrders = vi.hoisted(() => vi.fn());
vi.mock('../../../contexts/AuthContext', () => ({
  useAuth: () => ({ isAuthenticated: true, isLoading: false }),
}));
vi.mock('@/lib/api', () => ({ api: { getOrders } }));
vi.mock('next/navigation', async () =>
  (await import('../test-navigation')).navigationMock({ usePathname: () => '/account/orders' })
);
vi.mock('../../../contexts/StoreContext', () => ({
  useStore: () => ({ store: { id: 's' } }),
  useStoreUrl: () => (p: string) => p,
}));
vi.mock('../../../contexts/LanguageContext', () => ({
  useLanguage: () => ({ t: (e: string) => e, language: 'en' }),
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

const order = (n: number) => ({
  id: `o${n}`,
  orderNumber: String(n),
  status: 'pending',
  items: [],
});

describe('account orders', () => {
  it('shows older orders on request, and no button once all are shown', async () => {
    getOrders.mockImplementation(async (at?: { page: number }) => ({
      success: true,
      data: { orders: [order((at?.page ?? 1) === 1 ? 1002 : 1001)], meta: { totalPages: 2 } },
    }));
    render(<OrdersClient />);
    fireEvent.click(await screen.findByText('Show older orders'));
    await screen.findByText('#1001');
    expect(screen.getByText('#1002')).toBeTruthy();
    expect(screen.queryByText('Show older orders')).toBeNull();
  });
});
