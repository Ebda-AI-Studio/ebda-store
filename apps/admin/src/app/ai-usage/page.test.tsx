// @vitest-environment jsdom
/** The note about missing AI rates says "shows 0" only when the spend really is 0, and no currency is claimed for an amount. */
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

const { apiGet } = vi.hoisted(() => ({ apiGet: vi.fn() }));
vi.mock('../../lib/api', () => ({ apiGet }));
vi.mock('next-intl', () => ({ useLocale: () => 'en' }));
vi.mock('../../i18n/useT', () => ({
  useT: () => Object.assign((key: string) => key, { has: () => true }),
}));
vi.mock('../../components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('../../components/RequireSuperAdmin', () => ({
  RequireSuperAdmin: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import PlatformAiUsagePage from './page';
import { formatSignedPercent } from '@/lib/format';

afterEach(cleanup);

it.each([
  ['nothing priced', 0, 'noRatesConfiguredBody', 'noRatesNewCallsBody'],
  ['older calls priced', 3_200_000, 'noRatesNewCallsBody', 'noRatesConfiguredBody'],
])('rates not set, %s', async (_case, monthCostMicros, says, not) => {
  apiGet.mockResolvedValue({
    data: {
      platform: {
        todayCount: 1,
        monthCount: 2,
        totalCached: 0,
        totalUncached: 2,
        cacheHitRatio: 0,
        monthCostMicros,
        monthUnpricedCalls: 2,
        ratesConfigured: false,
      },
      stores: [],
    },
  });
  render(<PlatformAiUsagePage />);
  expect(await screen.findByText(says, { exact: false })).toBeTruthy();
  expect(screen.queryByText(not, { exact: false })).toBeNull();
  expect(!!screen.queryByText('spendCurrencyNote')).toBe(monthCostMicros > 0);
});

it('a signed percentage stays left to right inside an Arabic line', () => {
  expect(formatSignedPercent(8)).toBe('⁦+8.0%⁩');
  expect(formatSignedPercent(-3.25)).toBe('⁦-3.3%⁩');
});
