// @vitest-environment jsdom
/**
 * The orders app timeline against the REAL api client (only `fetch` faked): a failed load says so (it used to say "No timeline
 * events yet" and never asked again), reopening the panel retries, and an unworded event kind never prints its raw name.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MESSAGES } from '@/i18n/messages';

vi.mock('@/contexts/LanguageContext', () => ({
  useLanguage: () => ({ t: MESSAGES.en, locale: 'en' }),
}));

import { OrderTimeline } from './OrderTimeline';

const store = () => {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
  };
};
const reply = (status: number, body: string) =>
  ({
    status,
    ok: status >= 200 && status < 300,
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => JSON.parse(body),
    text: async () => body,
    clone() {
      return this;
    },
  }) as unknown as Response;

const GOOD = JSON.stringify({
  success: true,
  data: {
    timeline: [
      { at: '2026-12-01T10:00:00.000Z', source: 'audit', kind: 'order.refund_via_provider' },
      { at: '2026-12-01T09:00:00.000Z', source: 'audit', kind: 'order.brand_new_thing' },
    ],
  },
});

beforeEach(() => {
  vi.unstubAllGlobals();
  vi.stubGlobal('localStorage', store());
  vi.stubGlobal('sessionStorage', store());
});
afterEach(cleanup);

const toggle = () => fireEvent.click(screen.getByRole('button'));

it.each([
  ['a 500 answer', () => reply(500, JSON.stringify({ success: false, error: { code: 'X' } }))],
  ['a non-JSON answer', () => reply(502, 'Bad gateway')],
  [
    'a network failure',
    () => {
      throw new TypeError('Failed to fetch');
    },
  ],
])('%s says it could not load, and reopening retries', async (_n, fail) => {
  const fetchSpy = vi.fn(async () => fail());
  vi.stubGlobal('fetch', fetchSpy);
  render(<OrderTimeline storeId="s1" orderId="o1" />);
  toggle();
  expect((await screen.findByRole('alert')).textContent).toBe(
    MESSAGES.en.detail.timelineLoadFailed
  );
  expect(screen.queryByText(MESSAGES.en.detail.timelineEmpty)).toBeNull();
  const calls = fetchSpy.mock.calls.length;
  fetchSpy.mockImplementation(async () => reply(200, GOOD));
  toggle(); // close
  toggle(); // open: asks again
  expect(await screen.findByText('Refund sent through the payment provider')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(fetchSpy.mock.calls.length).toBeGreaterThan(calls);
  expect(screen.getByText('Order update')).toBeTruthy();
  expect(screen.queryByText(/brand new thing/i)).toBeNull();
});

it('a status change reads in the merchant words, never the stored codes; both languages have every status', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      reply(
        200,
        JSON.stringify({
          success: true,
          data: {
            timeline: [
              {
                at: '2026-12-01T10:00:00.000Z',
                source: 'order',
                kind: 'order.confirmed',
                fromStatus: 'pending',
                toStatus: 'confirmed',
              },
              {
                at: '2026-12-01T09:00:00.000Z',
                source: 'order',
                kind: 'order.processing',
                fromStatus: 'mystery_state',
                toStatus: 'processing',
              },
            ],
          },
        })
      )
    )
  );
  render(<OrderTimeline storeId="s1" orderId="o1" />);
  toggle();
  expect(await screen.findByText(MESSAGES.en.status.pending)).toBeTruthy();
  expect(screen.queryByText('pending')).toBeNull();
  expect(screen.queryByText('mystery_state')).toBeNull(); // an unworded status reads as a neutral word, not the code
  expect(screen.getByText(MESSAGES.en.statusOther)).toBeTruthy();
  for (const s of Object.keys(MESSAGES.en.status)) expect(MESSAGES.ar.status[s], s).toBeTruthy();
});
