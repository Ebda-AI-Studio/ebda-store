// @vitest-environment jsdom
/** GoldRateBanner: a rate waiting for the owner is shown even with zero gold products (it was hidden). */
import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const apiGet = vi.fn();
const apiPut = vi.fn();
vi.mock('../../apps/admin/src/lib/api', () => ({
  apiGet: (...a: unknown[]) => apiGet(...a),
  apiPut: (...a: unknown[]) => apiPut(...a),
}));
vi.mock('../../apps/admin/src/i18n/useT', () => ({ useT: () => (k: string) => k }));
vi.mock('next/link', () => ({
  default: (p: { children: React.ReactNode; href: string; className?: string }) => (
    <a href={p.href} className={p.className}>
      {p.children}
    </a>
  ),
}));

import { GoldRateBanner } from '../../apps/admin/src/app/stores/[id]/_components/GoldRateBanner';

afterEach(() => {
  cleanup();
  apiPut.mockReset();
});
const state = (over: object) => ({
  data: { settings: { enabled: true }, goldProductCount: 0, rates: [], pending: [], ...over },
});

describe('GoldRateBanner', () => {
  it('pending rate + disagreement + 0 gold products: the decision line shows', async () => {
    apiGet.mockResolvedValue(state({ pending: [{ id: 'r' }], disagreement: { diffBps: 281 } }));
    render(<GoldRateBanner storeId="s" />);
    expect((await screen.findByRole('alert')).textContent).toContain('disagree');
  });
  it('nothing pending and no gold products: renders nothing', async () => {
    apiGet.mockResolvedValue(state({}));
    const { container } = render(<GoldRateBanner storeId="s" />);
    await new Promise(r => setTimeout(r, 20));
    expect(container.innerHTML).toBe('');
  });
});

const SETTINGS = {
  enabled: true,
  feedEnabled: false,
  feedPremiumBps: 50,
  maxAgeMinutes: 1560,
  jumpConfirmBps: 500,
  roundingStep: 100,
  showBreakdown: true,
};
const warnState = (minutes: number, over: object = {}) =>
  state({
    settings: SETTINGS,
    goldProductCount: 0,
    rates: [{ karat: 21, ratePerGram: 576000, stale: false }],
    expiry: {
      manual: true,
      expiresInMinutes: minutes,
      warn: minutes > 0 && minutes <= 240,
      warnBeforeMinutes: 240,
    },
    ...over,
  });

describe('GoldRateBanner: the manual-rate expiry warning (before the block)', () => {
  it('inside the window it shows with the time left, with no gold product yet, and offers both actions', async () => {
    apiGet.mockResolvedValue(warnState(240));
    render(<GoldRateBanner storeId="s1" />);
    const box = await screen.findByTestId('gold-expiry-warning');
    expect(box.textContent).toContain('titleHours');
    expect(screen.getByText('turnOn')).toBeTruthy();
    expect(screen.getByText('enterRates').closest('a')?.getAttribute('href')).toBe(
      '/stores/s1/gold-rates#gold-rate-editor'
    );
  });
  it('under an hour left it counts in minutes', async () => {
    apiGet.mockResolvedValue(warnState(25));
    render(<GoldRateBanner storeId="s1" />);
    expect((await screen.findByTestId('gold-expiry-warning')).textContent).toContain(
      'titleMinutes'
    );
  });
  it('outside the window (241 min left), after the block (stale), or on the automatic rate: no warning', async () => {
    apiGet.mockResolvedValue(warnState(241));
    const a = render(<GoldRateBanner storeId="s1" />);
    await new Promise(r => setTimeout(r, 20));
    expect(a.container.innerHTML).toBe('');
    a.unmount();
    apiGet.mockResolvedValue(
      warnState(240, { rates: [{ karat: 21, ratePerGram: 576000, stale: true }] })
    );
    const b = render(<GoldRateBanner storeId="s1" />);
    await new Promise(r => setTimeout(r, 20));
    expect(b.container.querySelector('[data-testid="gold-expiry-warning"]')).toBeNull();
    b.unmount();
    apiGet.mockResolvedValue(
      warnState(240, {
        expiry: { manual: false, expiresInMinutes: null, warn: false, warnBeforeMinutes: 240 },
      })
    );
    const c = render(<GoldRateBanner storeId="s1" />);
    await new Promise(r => setTimeout(r, 20));
    expect(c.container.innerHTML).toBe('');
  });
  it('the one-tap turns the automatic rate on: the full settings are sent, only feedEnabled flips', async () => {
    apiGet.mockResolvedValue(warnState(120));
    apiPut.mockResolvedValue({ data: {}, error: null });
    render(<GoldRateBanner storeId="s1" />);
    fireEvent.click(await screen.findByText('turnOn'));
    await waitFor(() => expect(apiPut).toHaveBeenCalledTimes(1));
    expect(apiPut).toHaveBeenCalledWith('/api/v1/stores/s1/gold-rates/settings', {
      ...SETTINGS,
      feedEnabled: true,
    });
    expect(await screen.findByText('done')).toBeTruthy();
  });
  it('staff (403) are told only the owner can do it; the rates link stays', async () => {
    apiGet.mockResolvedValue(warnState(120));
    apiPut.mockResolvedValue({ data: null, error: { status: 403, message: 'no' } });
    render(<GoldRateBanner storeId="s1" />);
    fireEvent.click(await screen.findByText('turnOn'));
    expect(await screen.findByText('noPermission')).toBeTruthy();
    expect(screen.getByText('enterRates')).toBeTruthy();
  });
});
