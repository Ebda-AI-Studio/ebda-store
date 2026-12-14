// @vitest-environment jsdom
/** The shop home shows two sales figures that count different orders: each says what it counts. And the top segment tile shows up. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

vi.mock('@/i18n/useT', () => {
  const t = (k: string) => k;
  return { useT: () => t };
});
vi.mock('../../../../hooks/useFeatures', () => ({
  useFeatures: () => ({ isEnabled: () => true, isLoading: false }),
}));
vi.mock('../../../../lib/api', () => ({
  apiGetQuiet: async (url: string) => ({
    error: null,
    data: url.endsWith('/finance/dashboard')
      ? { thisMonth: { revenue: 4835600, expenses: 0, net: 4835600 }, cash: [], stockValue: 0 }
      : url.endsWith('/insights/segments')
        ? {
            segments: [
              { segment: 'vip', count: 1 },
              { segment: 'new_customer', count: 9 },
            ],
          }
        : null,
  }),
}));

import { DashboardAccountingSummary } from './DashboardAccountingSummary';
import { SalesHero } from './StorePulse';

afterEach(cleanup);

describe('what each sales figure counts', () => {
  it('the books tile says so, and the top segment is the one with most customers', async () => {
    render(<DashboardAccountingSummary storeId="s1" />);
    expect(await screen.findByText('revenueBasis')).toBeTruthy();
    expect(screen.getByText('new_customer')).toBeTruthy();
  });

  it('the pulse figure says so', () => {
    const stats = {
      totalRevenue: 5907600,
      totalOrders: 8,
      totalCustomers: 5,
      averageOrderValue: 15625,
      conversionRate: null,
      revenueChange: 25,
      ordersChange: 0,
      customersChange: 0,
    };
    render(
      <SalesHero
        stats={stats}
        sales={null}
        period="this_month"
        onRetry={() => {}}
        onShare={() => {}}
      />
    );
    expect(screen.getByText('salesBasis')).toBeTruthy();
  });
});
