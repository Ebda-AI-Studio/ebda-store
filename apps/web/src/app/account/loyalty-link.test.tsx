// @vitest-environment jsdom
/** The shop switched its points programme off: a shopper who still has points keeps the way to them, in the menu and on the dashboard. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AnchorHTMLAttributes, ReactNode } from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({ features: [] as string[], points: null as unknown, get: vi.fn() }));
vi.mock('@/lib/api', () => ({
  api: {
    getOrders: async () => ({ success: true, data: { orders: [], meta: { total: 0 } } }),
    get: h.get,
  },
}));
vi.mock('next/navigation', () => ({ usePathname: () => '/account', useRouter: () => ({}) }));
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
  useFeatures: () => ({ isEnabled: (k: string) => h.features.includes(k) }),
}));
vi.mock('../../hooks/useLocalePrice', () => ({ useLocalePrice: () => String }));
vi.mock('../../hooks/useWallet', () => ({ useWallet: () => ({ wallet: null }) }));
vi.mock('../../components', () => ({
  ShopChrome: (p: { children: ReactNode }) => <div>{p.children}</div>,
}));
vi.mock('../../components/StoreLink', () => ({
  default: (p: AnchorHTMLAttributes<HTMLAnchorElement>) => <a {...p} />,
}));

import AccountLayout from './layout';
import AccountDashboardClient from './AccountDashboardClient';

beforeEach(() => {
  h.get.mockReset();
  h.get.mockImplementation(async (url: string) =>
    url.endsWith('/my-points')
      ? { success: true, data: { points: h.points } }
      : { success: true, data: { items: [] } }
  );
});
afterEach(cleanup);

const show = async (features: string[], points: unknown) => {
  h.features = features;
  h.points = points;
  render(
    <AccountLayout>
      <AccountDashboardClient />
    </AccountLayout>
  );
  await screen.findByText('No orders yet');
};
const links = () =>
  screen.getAllByRole('link').filter(a => a.getAttribute('href') === '/account/loyalty');
const asked = () => h.get.mock.calls.filter(([url]) => String(url).endsWith('/my-points'));

it('switched off, points left: both links stay, nothing promises new points, one request', async () => {
  await show(['loyalty.switched_off'], { points: 345 });
  await waitFor(() => expect(links()).toHaveLength(2));
  expect(screen.getByText('See the points you have')).toBeTruthy();
  expect(screen.queryByText(/Earn points on every order/)).toBeNull();
  expect(asked()).toHaveLength(1);
});

it.each([
  ['no account', null],
  ['a balance of 0', { points: 0 }],
])('switched off, %s: no link', async (_name, points) => {
  await show(['loyalty.switched_off'], points);
  await waitFor(() => expect(asked()).toHaveLength(1));
  await h.get.mock.results[0]?.value;
  expect(links()).toHaveLength(0);
});

it('switched on: both links as before, without asking', async () => {
  await show(['loyalty'], null);
  expect(links()).toHaveLength(2);
  expect(screen.getByText(/Earn points on every order/)).toBeTruthy();
  expect(asked()).toHaveLength(0);
});

it('not in the plan: no link and no request', async () => {
  await show([], { points: 345 });
  expect(links()).toHaveLength(0);
  expect(asked()).toHaveLength(0);
});
