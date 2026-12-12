// @vitest-environment jsdom
/**
 * The insights overview with the real Arabic and English texts: amounts are grouped, the segment has its name in the language of the
 * screen, and the numbers do not wait for the AI sentence.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import ar from '../../../../../i18n/messages/ar.json';
import en from '../../../../../i18n/messages/en.json';

const h = vi.hoisted(() => ({ locale: 'ar', quiet: vi.fn(), data: null as unknown }));
vi.mock('next/navigation', () => ({ useParams: () => ({ id: 's1' }) }));
vi.mock('next-intl', () => ({ useLocale: () => h.locale }));
vi.mock('@/i18n/useT', () => ({
  useT: (ns: string) => (key: string) =>
    `${ns}.${key}`
      .split('.')
      .reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], h.locale === 'ar' ? ar : en),
}));
vi.mock('@/components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('@/components/insights/SalesForecast', () => ({ SalesForecast: () => null }));
const figures = {
  aov: { thisPeriodFils: 172200.4, lastPeriodFils: 0 },
  mrr30d: 4821600,
  repeatPurchaseRate: null,
  topSegment: { segment: 'new_customer', count: 4, revenueContributionFils: 1132000 },
  topSkus: [],
  yesterdayFunnel: null,
};
vi.mock('@/lib/api', () => ({
  apiGet: async () => ({ data: h.data ?? figures, error: null }),
  apiGetQuiet: h.quiet,
}));

import Page from './page';

afterEach(() => {
  cleanup();
  h.quiet.mockReset();
  h.data = null;
});

describe('insights overview', () => {
  it.each([
    ['ar', 'جديد'],
    ['en', 'New'],
  ])(
    '%s: grouped amounts and a translated segment, while the AI is still thinking',
    async (locale, segment) => {
      h.locale = locale;
      h.quiet.mockReturnValue(new Promise(() => {})); // never answers
      render(<Page />);
      expect(await screen.findByText(/48,216/)).toBeTruthy();
      expect(screen.getByText(/1,722/)).toBeTruthy();
      expect(screen.getByText(segment)).toBeTruthy();
    }
  );

  it('"figures come after the first night" stands only on a page without figures', async () => {
    h.locale = 'en';
    h.quiet.mockResolvedValue({ data: null });
    render(<Page />);
    expect(await screen.findByText(/48,216/)).toBeTruthy();
    expect(screen.queryByText(en.insights.dashboard.noDataYet)).toBeNull();
    cleanup();
    h.data = {
      ...figures,
      aov: { thisPeriodFils: 0, lastPeriodFils: 0 },
      mrr30d: 0,
      topSegment: null,
    };
    render(<Page />);
    expect(await screen.findByText(en.insights.dashboard.noDataYet)).toBeTruthy();
  });

  it('the sentence joins the page when it arrives, in Arabic on an Arabic page', async () => {
    h.locale = 'ar';
    h.quiet.mockResolvedValue({
      data: { narration: { en: 'New leads.', ar: 'العملاء الجدد في المقدمة.' } },
    });
    render(<Page />);
    expect(await screen.findByText(/العملاء الجدد في المقدمة/)).toBeTruthy();
    expect(h.quiet).toHaveBeenCalledWith('/api/v1/stores/s1/insights/narration/segment');
  });
});
