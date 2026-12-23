// @vitest-environment jsdom
/** Unknown is never zero: a failed load must not read "0 orders" and "No orders yet" beside the error. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AnchorHTMLAttributes } from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';

const { getOrders, get } = vi.hoisted(() => ({ getOrders: vi.fn(), get: vi.fn() }));
vi.mock('@/lib/api', () => ({ api: { getOrders, get } }));
vi.mock('next/navigation', async () => (await import('./test-navigation')).navigationMock());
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

beforeEach(() => get.mockResolvedValue({ success: false }));
afterEach(cleanup);
const addressStat = () => screen.getByText('Saved Addresses').previousElementSibling?.textContent;
const orderStat = () => screen.getByText('Total Orders').previousElementSibling?.textContent;

it('a failed load shows a dash, not zero, and does not say there are no orders', async () => {
  getOrders.mockRejectedValue(new Error('offline'));
  render(<AccountDashboardClient />);
  await screen.findByRole('button', { name: 'Try again' });
  expect(orderStat()).toBe('–');
  expect(screen.queryByText('No orders yet')).toBeNull();
});

it('an ended sign-in offers to sign in and come back, in the shopper’s words, not the server’s', async () => {
  getOrders.mockResolvedValue({
    success: false,
    error: { code: 'UNAUTHORIZED', message: 'Authentication required' },
  });
  render(<AccountDashboardClient />);
  const signIn = await screen.findByRole('link', { name: 'Sign in' });
  expect(signIn.getAttribute('href')).toBe('/auth/login?redirect=%2Faccount');
  expect(screen.queryByText(/Authentication required/)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
});

it('any other server error keeps "try again" and never prints the server’s message', async () => {
  getOrders.mockResolvedValue({ success: false, error: { code: 'INTERNAL', message: 'boom' } });
  render(<AccountDashboardClient />);
  await screen.findByRole('button', { name: 'Try again' });
  expect(screen.queryByText(/boom/)).toBeNull();
  expect(screen.queryByRole('link', { name: 'Sign in' })).toBeNull();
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

it('the saved-addresses count is the saved list, not the addresses of past orders; unknown is a dash', async () => {
  const order = {
    orderNumber: '1',
    status: 'pending',
    total: 1,
    createdAt: '2026-12-01T10:00:00Z',
  };
  const orders = [
    { ...order, id: 'a', items: [], shippingAddress: { street: 'one' } },
    { ...order, id: 'b', items: [], shippingAddress: { street: 'two' } },
  ];
  getOrders.mockResolvedValue({ success: true, data: { orders, meta: { total: 2 } } });
  get.mockImplementation(async (path: string) =>
    path === '/addresses'
      ? { success: true, data: { addresses: [{ id: 'x' }] } }
      : { success: false }
  );
  const first = render(<AccountDashboardClient />);
  await screen.findByText('Saved Addresses');
  await waitFor(() => expect(addressStat()).toBe('1'));
  first.unmount();
  get.mockResolvedValue({ success: false });
  render(<AccountDashboardClient />);
  await screen.findByText('Saved Addresses');
  expect(addressStat()).toBe('–');
});
