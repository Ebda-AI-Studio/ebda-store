// @vitest-environment jsdom
/**
 * A store that sold more products than the forecast covers (300 best sellers) is told so in one sentence, with the
 * number from the API. A smaller store sees nothing extra.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import ar from '../../i18n/fragments/sales-forecast.ar.json';
import en from '../../i18n/fragments/sales-forecast.en.json';

const { apiGet } = vi.hoisted(() => ({ apiGet: vi.fn() }));
vi.mock('@/lib/api', () => ({ apiGet }));
vi.mock('next-intl', () => ({ useLocale: () => 'en' }));
vi.mock('@/i18n/useT', () => ({
  useT: () => (k: string, p?: Record<string, unknown>) => (p ? `${k}|${JSON.stringify(p)}` : k),
}));

import { SalesForecast } from './SalesForecast';

afterEach(() => {
  cleanup();
  apiGet.mockReset();
});

const base = {
  revenue: { status: 'insufficient', historyDays: 3, neededDays: 56 },
  stockout: { rows: [], notEnoughSales: 0, fineForNow: 2 },
};

describe('SalesForecast 300-product sentence', () => {
  it('shows the sentence with the limit when the API says the list was capped', async () => {
    apiGet.mockResolvedValue({
      data: { ...base, stockout: { ...base.stockout, capped: true, maxProducts: 300 } },
      error: null,
    });
    render(<SalesForecast storeId="s1" />);
    await waitFor(() => expect(screen.getByText('cappedProducts|{"count":300}')).toBeTruthy());
  });
  it('shows nothing extra for a store under the limit', async () => {
    apiGet.mockResolvedValue({ data: base, error: null });
    render(<SalesForecast storeId="s1" />);
    await waitFor(() => expect(screen.getByText('noneRunningOut')).toBeTruthy());
    expect(screen.queryByText(/cappedProducts/)).toBeNull();
  });
  it('has the sentence in Arabic and English', () => {
    const key = (o: typeof en) => o.insights.dashboard.forecast;
    expect(key(en as never).cappedProducts).toContain('{count');
    expect(key(ar as never).cappedProducts).toContain('{count');
  });
});
