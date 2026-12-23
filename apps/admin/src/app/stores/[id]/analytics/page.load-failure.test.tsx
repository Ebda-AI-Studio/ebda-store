// @vitest-environment jsdom
/** With a failed load, the product cards must not say "none" under the error. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { useAnalytics } from './_hooks/useAnalytics';

vi.mock('@/i18n/useT', () => ({ useT: (ns: string) => (k: string) => `${ns}.${k}` }));
vi.mock('next/navigation', () => ({ useParams: () => ({ id: 's1' }) }));
vi.mock('../../../../components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('../../../../components/DateRangePicker', () => ({ DateRangePicker: () => null }));
vi.mock('./_components/AnalyticsStatsGrid', () => ({ AnalyticsStatsGrid: () => null }));
vi.mock('./_components/RevenueChart', () => ({ RevenueChart: () => <p>sales</p> }));
vi.mock('./_components/RecentOrdersCard', () => ({ RecentOrdersCard: () => <p>recent</p> }));
vi.mock('./_components/PriceSourceCard', () => ({ PriceSourceCard: () => null }));
vi.mock('./_components/ZeroResultSearchesCard', () => ({ ZeroResultSearchesCard: () => null }));
vi.mock('./_components/TopProductsTable', () => ({ TopProductsTable: () => <p>top</p> }));
vi.mock('./_components/LowStockAlertsCard', () => ({ LowStockAlertsCard: () => <p>low</p> }));
vi.mock('./_hooks/useAnalytics', () => ({ useAnalytics: vi.fn() }));

import AnalyticsPage from './page';

const state = (error: string | null) =>
  vi.mocked(useAnalytics).mockReturnValue({
    cashflow: [],
    salesData: [],
    topProducts: [],
    recentOrders: [],
    lowStockProducts: [],
    isLoading: false,
    error,
    refetch: vi.fn(),
  } as never);

afterEach(cleanup);

describe('analytics: a failed request', () => {
  it('shows the error and retry, not empty product cards', () => {
    state('boom');
    render(<AnalyticsPage />);
    expect(screen.getByText('boom')).toBeTruthy();
    expect(screen.getByText('analytics.errors.retry')).toBeTruthy();
    expect(screen.queryByText('sales')).toBeNull();
    expect(screen.queryByText('top')).toBeNull();
    expect(screen.queryByText('low')).toBeNull();
    expect(screen.queryByText('recent')).toBeNull();
  });

  it('shows the cards when the load worked', () => {
    state(null);
    render(<AnalyticsPage />);
    expect(screen.getByText('sales')).toBeTruthy();
    expect(screen.getByText('top')).toBeTruthy();
    expect(screen.getByText('low')).toBeTruthy();
    expect(screen.getByText('recent')).toBeTruthy();
  });
});
