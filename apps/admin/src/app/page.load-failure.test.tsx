// @vitest-environment jsdom
/** Platform home: a refused dashboard request is an error whose retry really asks again, never "no stores yet" (row 4204). */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';

const { apiGet, router, stores } = vi.hoisted(() => ({
  apiGet: vi.fn(),
  router: { replace: () => {}, push: () => {} },
  stores: { selectedStoreId: 'all', stores: [], isLoading: false },
}));
vi.mock('../lib/api', () => ({ apiGet }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('next/link', () => ({
  default: ({ children }: { children: ReactNode }) => <a>{children}</a>,
}));
vi.mock('@/i18n/useT', () => ({ useT: () => (key: string) => key }));
vi.mock('../lib/auth', () => ({ useAuth: () => ({ user: { role: 'super_admin' } }) }));
vi.mock('../contexts/StoreContext', () => ({ useStore: () => stores }));
vi.mock('../components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock('./_components/StatsGrid', () => ({ StatsGrid: () => null }));
vi.mock('./_components/RecentStores', () => ({ RecentStores: () => <p>recent stores</p> }));
vi.mock('./_components/RecentOrders', () => ({ RecentOrders: () => <p>recent orders</p> }));
vi.mock('./_components/ReferralCard', () => ({ ReferralCard: () => null }));
vi.mock('./_components/QuickActions', () => ({ QuickActions: () => null }));

import DashboardPage from './page';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('platform home: a refused request', () => {
  it('shows the error, and the retry loads the page', async () => {
    apiGet.mockResolvedValueOnce({ data: null, error: { status: 429, message: 'slow down' } });
    apiGet.mockResolvedValue({
      data: { stats: {}, recentStores: [], recentOrders: [] },
      error: null,
    });
    render(<DashboardPage />);
    expect(await screen.findByText('loadFailed')).toBeTruthy();
    expect(screen.queryByText('recent stores')).toBeNull();
    expect(screen.queryByText('recent orders')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'retry' }));
    expect(await screen.findByText('recent stores')).toBeTruthy();
    expect(apiGet).toHaveBeenCalledTimes(2);
  });
});
