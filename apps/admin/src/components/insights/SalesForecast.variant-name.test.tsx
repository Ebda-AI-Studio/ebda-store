// @vitest-environment jsdom
/** The size or colour of a product that runs out reads in the language of the screen; without an Arabic name the one it has stays. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

const h = vi.hoisted(() => ({ apiGet: vi.fn(), locale: 'ar' }));
vi.mock('@/lib/api', () => ({ apiGet: h.apiGet }));
vi.mock('next-intl', () => ({ useLocale: () => h.locale }));
vi.mock('@/i18n/useT', () => ({ useT: () => (k: string) => k }));

import { SalesForecast } from './SalesForecast';

afterEach(cleanup);

const row = (variantNameAr: string | null) => ({
  productId: 'p',
  variantId: 'v',
  name: 'Shirt',
  nameAr: 'قميص',
  variantName: 'Large / Red',
  variantNameAr,
  stock: 4,
  stockoutDate: '2026-12-20',
  daysOfCover: 12,
  demand30d: 10,
  confidence: 'high',
});
const answer = (r: object) =>
  h.apiGet.mockResolvedValue({
    data: {
      revenue: { status: 'insufficient', historyDays: 3, neededDays: 56 },
      stockout: { rows: [r], notEnoughSales: 0, fineForNow: 0 },
    },
    error: null,
  });

describe('SalesForecast variant name', () => {
  it.each([
    ['ar', 'كبير / أحمر', 'قميص - كبير / أحمر'],
    ['ar', null, 'قميص - Large / Red'],
    ['en', 'كبير / أحمر', 'Shirt - Large / Red'],
  ])('%s with Arabic name %s reads %s', async (locale, ar, text) => {
    h.locale = locale;
    answer(row(ar));
    render(<SalesForecast storeId="s1" />);
    expect(await screen.findByText(text)).toBeTruthy();
  });
});
