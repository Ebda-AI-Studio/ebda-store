// @vitest-environment jsdom
/**
 * The order timeline against the REAL admin API client (only `fetch` faked): a failed load says so and reopening the panel asks
 * again; an event kind with no entry never prints its raw name.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import en from '../../i18n/messages/en.json';
import { OrderLifecycleTimeline } from './OrderLifecycleTimeline';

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
      { at: '2026-12-01T10:00:00.000Z', source: 'audit', kind: 'order.cod_outcome' },
      { at: '2026-12-01T09:00:00.000Z', source: 'audit', kind: 'order.brand_new_thing' },
    ],
  },
});

beforeEach(() => {
  vi.unstubAllGlobals();
  vi.stubGlobal('localStorage', store());
  vi.stubGlobal('sessionStorage', store());
  document.documentElement.lang = 'en'; // the page's language drives the event words
});
afterEach(cleanup);

const show = () =>
  render(
    <NextIntlClientProvider locale="en" messages={en} timeZone="Africa/Cairo">
      <OrderLifecycleTimeline storeId="s1" orderId="o1" />
    </NextIntlClientProvider>
  );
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
  show();
  toggle();
  expect((await screen.findByRole('alert')).textContent).toContain(
    'Could not load the order timeline'
  );
  expect(screen.queryByText('No timeline events yet')).toBeNull();
  const calls = fetchSpy.mock.calls.length;
  fetchSpy.mockImplementation(async () => reply(200, GOOD));
  toggle(); // close
  toggle(); // open: asks again
  expect(await screen.findByText('Cash on delivery outcome recorded')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(fetchSpy.mock.calls.length).toBeGreaterThan(calls);
  // a kind nobody worded reads as a neutral update, never "order brand new thing"
  expect(screen.getByText('Order update')).toBeTruthy();
  expect(screen.queryByText(/brand new thing/i)).toBeNull();
});

it('words the new merchant events in Arabic on an Arabic page', async () => {
  document.documentElement.lang = 'ar';
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => reply(200, GOOD))
  );
  show();
  toggle();
  expect(await screen.findByText('تم تسجيل نتيجة الدفع عند الاستلام')).toBeTruthy();
  expect(screen.getByText('تحديث على الطلب')).toBeTruthy();
});

const CHANGE = JSON.stringify({
  success: true,
  data: {
    timeline: [
      {
        at: '2026-12-01T10:00:00.000Z',
        source: 'order',
        kind: 'order.refunded',
        fromStatus: 'delivered',
        toStatus: 'refunded',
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
});

it.each([
  ['en', 'Delivered', 'Refunded'],
  ['ar', 'تم التوصيل', 'مُسترد'],
] as const)(
  'status chips use the merchant words, never the stored codes (%s)',
  async (lang, from, to) => {
    document.documentElement.lang = lang;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => reply(200, CHANGE))
    );
    const { container } = show();
    toggle();
    expect(await screen.findByText(from)).toBeTruthy();
    expect(screen.getByText(to)).toBeTruthy();
    expect(screen.queryByText('delivered')).toBeNull(); // the stored code as a chip
    expect(screen.queryByText('refunded')).toBeNull();
    expect(container.textContent).not.toContain('mystery_state');
    // the arrow turns around in Arabic (rtl) and the unworded status reads as a neutral word
    expect(container.textContent).toContain(lang === 'ar' ? 'حالة أخرى' : 'Other status');
    expect(container.querySelectorAll('[aria-hidden].rtl\\:rotate-180').length).toBeGreaterThan(0);
    expect(container.textContent).not.toContain('mystery');
  }
);
