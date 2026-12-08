// @vitest-environment jsdom
/** The shop has the plan feature but its programme is switched off: the page says so instead of showing a balance of 0. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({
  store: { id: 'store-1', timezone: 'Africa/Cairo' },
  toast: { success: () => undefined, error: () => undefined },
}));
vi.mock('../../../contexts/StoreContext', () => ({ useStore: () => ({ store: h.store }) }));
vi.mock('../../../contexts/LanguageContext', () => ({
  useLanguage: () => ({ t: (en: string) => en, language: 'en' }),
}));
vi.mock('../../../hooks/useNumerals', () => ({
  useNumerals: () => ({ localize: (s: string) => s }),
}));
vi.mock('../../../contexts/FeatureContext', () => ({
  useFeatures: () => ({ isEnabled: () => true }),
}));
vi.mock('../../../lib/api', () => ({ API_URL: 'https://api.test', api: {} }));
vi.mock('@ebda/ui', () => ({ useToast: () => h.toast }));

import LoyaltyClient from './LoyaltyClient';

let points: object | null;
let enabled: boolean;
beforeEach(() => {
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

  it('off but the shopper has points: they stay visible', async () => {
    points = { points: 345, tier: 'bronze' };
    enabled = false;
    render(<LoyaltyClient />);
    await waitFor(() => expect(screen.getByText('345')).toBeTruthy());
    expect(screen.queryByText('Loyalty Program Not Enabled')).toBeNull();
  });

  it('on and no points: not shown as switched off', async () => {
    points = null;
    enabled = true;
    render(<LoyaltyClient />);
    await waitFor(() => expect(screen.getByText('Current Balance')).toBeTruthy());
    expect(screen.queryByText('Loyalty Program Not Enabled')).toBeNull();
  });
});
