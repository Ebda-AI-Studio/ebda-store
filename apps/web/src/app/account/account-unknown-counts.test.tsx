// @vitest-environment jsdom
/** Unknown is never zero: a failed load must not read "0 orders" and "No orders yet" beside the error. */
import { afterEach, expect, it, vi } from 'vitest';
import type { AnchorHTMLAttributes } from 'react';
import { cleanup, render, screen } from '@testing-library/react';

const { getOrders } = vi.hoisted(() => ({ getOrders: vi.fn() }));
vi.mock('@/lib/api', () => ({ api: { getOrders, get: async () => ({ success: false }) } }));
vi.mock('../../contexts/LanguageContext', () => ({
  useLanguage: () => ({ language: 'en', t: (en: string) => en }),
  translations: {},
}));
vi.mock('../../contexts/StoreContext', () => ({
  useStoreUrl: () => (p: string) => p,
  useStore: () => ({ store: { id: 'store-1', timezone: 'Africa/Cairo', theme: {} } }),
}));
vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'u1' }, isAuthenticated: true, isLoading: false }),
}));
vi.mock('../../contexts/FeatureContext', () => ({
  useFeatures: () => ({ isEnabled: () => true }),
}));
vi.mock('../../hooks/useLocalePrice', () => ({ useLocalePrice: () => String }));
vi.mock('../../components/StoreLink', () => ({
  default: (p: AnchorHTMLAttributes<HTMLAnchorElement>) => <a {...p} />,
}));

import AccountDashboardClient from './AccountDashboardClient';

afterEach(cleanup);
const orderStat = () => screen.getByText('Total Orders').previousElementSibling?.textContent;

it('a failed load shows a dash, not zero, and does not say there are no orders', async () => {
  getOrders.mockRejectedValue(new Error('offline'));
  render(<AccountDashboardClient />);
  await screen.findByText(/Unable to load orders/);
  expect(orderStat()).toBe('–');
  expect(screen.queryByText('No orders yet')).toBeNull();
});

it('a real zero is still zero, and the total is the server count, not the three shown', async () => {
  getOrders.mockResolvedValue({ success: true, data: { orders: [], meta: { total: 0 } } });
  const first = render(<AccountDashboardClient />);
  await screen.findByText('No orders yet');
  expect(orderStat()).toBe('0');
  first.unmount();
  const order = {
    orderNumber: '1',
    status: 'pending',
    total: 1,
    createdAt: '2026-12-01T10:00:00Z',
  };
  const orders = ['a', 'b', 'c', 'd'].map(id => ({ ...order, id, items: [] }));
  getOrders.mockResolvedValue({ success: true, data: { orders, meta: { total: 27 } } });
  render(<AccountDashboardClient />);
  await screen.findByText('27');
});
