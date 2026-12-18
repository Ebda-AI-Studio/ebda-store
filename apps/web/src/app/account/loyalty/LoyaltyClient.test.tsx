// @vitest-environment jsdom
/** The shop has the plan feature but its programme is switched off: the page says so instead of showing a balance of 0. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({
  lang: 'en',
  isEnabled: () => true, // one identity, as the real context gives: the page loads again when it changes
  store: { id: 'store-1', timezone: 'Africa/Cairo' },
  toast: { success: () => undefined, error: () => undefined },
}));
vi.mock('../../../contexts/StoreContext', () => ({ useStore: () => ({ store: h.store }) }));
vi.mock('../../../contexts/LanguageContext', () => ({
  useLanguage: () => ({
    t: (en: string, ar: string) => (h.lang === 'ar' ? ar : en),
    language: h.lang,
  }),
}));
vi.mock('../../../hooks/useNumerals', () => ({
  useNumerals: () => ({ localize: (s: string) => s }),
}));
vi.mock('../../../contexts/FeatureContext', () => ({
  useFeatures: () => ({ isEnabled: h.isEnabled }),
}));
vi.mock('../../../lib/api', () => ({ API_URL: 'https://api.test', api: {} }));
vi.mock('@ebda/ui', () => ({ useToast: () => h.toast }));

import LoyaltyClient from './LoyaltyClient';

let points: object | null;
let enabled: boolean;
beforeEach(() => {
  h.lang = 'en';
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const data = url.endsWith('/info')
        ? { enabled }
        : url.endsWith('/my-points')
          ? { points }
          : { transactions: [] };
      return { ok: true, status: 200, json: async () => ({ success: true, data }) };
    })
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the loyalty page and the switch of the shop', () => {
  it('off and no points: "not enabled", no balance', async () => {
    points = null;
    enabled = false;
    render(<LoyaltyClient />);
    await waitFor(() => expect(screen.getByText('Loyalty Program Not Enabled')).toBeTruthy());
    expect(screen.queryByText('Current Balance')).toBeNull();
  });

  it.each([
    ['en', /switched its loyalty program off, so you cannot earn or use points now/],
    ['ar', /المتجر ده قفل برنامج الولاء، فمش هتقدر تكسب نقط أو تستخدمها دلوقتي/],
  ])(
    '%s, off but the shopper has points: they stay visible, with a line that it is off',
    async (lang, says) => {
      h.lang = lang;
      points = { points: 345, tier: 'bronze' };
      enabled = false;
      render(<LoyaltyClient />);
      await waitFor(() => expect(screen.getByText('345')).toBeTruthy());
      expect(screen.getByRole('status').textContent).toMatch(says);
      expect(screen.queryByText('Loyalty Program Not Enabled')).toBeNull();
    }
  );

  it('on and the shopper has points: no such line', async () => {
    points = { points: 345, tier: 'bronze' };
    enabled = true;
    render(<LoyaltyClient />);
    await waitFor(() => expect(screen.getByText('345')).toBeTruthy());
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('on and no points: not shown as switched off', async () => {
    points = null;
    enabled = true;
    render(<LoyaltyClient />);
    // found-money 3379: no points record yet shows the Join card (the welcome bonus), never «0 points»
    await waitFor(() => expect(screen.getByText('Join Now')).toBeTruthy());
    expect(screen.queryByText('Current Balance')).toBeNull();
    expect(screen.queryByText('Loyalty Program Not Enabled')).toBeNull();
  });
});
