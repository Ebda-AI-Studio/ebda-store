// @vitest-environment jsdom
/**
 * The return timeline against the REAL admin API client: only `fetch` is faked. `apiGet` never rejects for a failed request; it
 * resolves `{ data: null, error }` (non-2xx, non-JSON, offline). The panel must say it could not load, not "No timeline events yet",
 * and must try again when it is opened again.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import ar from '../../i18n/messages/ar.json';
import en from '../../i18n/messages/en.json';
import { ReturnLifecycleTimeline } from './ReturnLifecycleTimeline';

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
    returnNumber: 'R1',
    timeline: [
      {
        id: 'e1',
        at: '2026-12-01T10:00:00.000Z',
        action: 'return.cancelled',
        details: {},
        actorName: null,
        actorRole: null,
      },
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

const show = (locale: 'en' | 'ar') =>
  render(
    <NextIntlClientProvider
      locale={locale}
      messages={locale === 'ar' ? ar : en}
      timeZone="Africa/Cairo"
    >
      <ReturnLifecycleTimeline storeId="s1" returnId="r1" />
    </NextIntlClientProvider>
  );
const toggle = () => fireEvent.click(screen.getByRole('button'));
const NO_EVENTS = /No timeline events yet|لسه مفيش أحداث في المسار/;

it.each([
  ['a 500 answer', () => reply(500, JSON.stringify({ success: false, error: { code: 'X' } }))],
  ['a non-JSON answer', () => reply(502, 'Bad gateway')],
  [
    'a network failure',
    () => {
      throw new TypeError('Failed to fetch');
    },
  ],
])('%s says it could not load, never "no events yet", and reopening retries', async (_n, fail) => {
  const fetchSpy = vi.fn(async () => fail());
  vi.stubGlobal('fetch', fetchSpy);
  show('en');
  toggle(); // open
  expect((await screen.findByRole('alert')).textContent).toContain(
    'Could not load the return timeline'
  );
  expect(screen.queryByText(NO_EVENTS)).toBeNull();
  const calls = fetchSpy.mock.calls.length;
  // the endpoint recovers; close and open again
  fetchSpy.mockImplementation(async () => reply(200, GOOD));
  toggle(); // close
  toggle(); // open: retries
  expect(await screen.findByText('Return cancelled')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(fetchSpy.mock.calls.length).toBeGreaterThan(calls);
});

it('says so in Arabic too', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => reply(500, '{}'))
  );
  show('ar');
  toggle();
  expect((await screen.findByRole('alert')).textContent).toContain('مقدرناش نحمّل مسار الإرجاع');
});

it('an empty history is still "no events yet" (a good answer with no rows)', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => reply(200, JSON.stringify({ success: true, data: { timeline: [] } })))
  );
  show('en');
  toggle();
  expect(await screen.findByText(NO_EVENTS)).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
});

const STORED = JSON.stringify({
  success: true,
  data: {
    returnNumber: 'R1',
    timeline: [
      {
        id: 'e1',
        at: '2026-12-01T10:00:00.000Z',
        action: 'return.created_by_merchant', // a row already stored under this name
        details: {},
        actorName: null,
        actorRole: null,
      },
      {
        id: 'e2',
        at: '2026-12-01T09:00:00.000Z',
        action: 'return.brand_new_thing',
        details: {},
        actorName: null,
        actorRole: null,
      },
    ],
  },
});

it('English: one language only, and a stored "created by merchant" row reads properly', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => reply(200, STORED))
  );
  const { container } = show('en');
  toggle();
  expect(await screen.findByText('Return opened by the store')).toBeTruthy();
  expect(screen.getByText('Return update')).toBeTruthy(); // an unworded kind, never "return brand new thing"
  expect(container.textContent).not.toMatch(/[؀-ۿ]/); // no Arabic beside the English
  expect(container.textContent).not.toMatch(/created by merchant|brand new thing/i);
});

it('Arabic: one language only', async () => {
  document.documentElement.lang = 'ar';
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => reply(200, STORED))
  );
  const { container } = show('ar');
  toggle();
  expect(await screen.findByText('المتجر فتح طلب الإرجاع')).toBeTruthy();
  expect(container.textContent).not.toMatch(/Return opened|Return update|created by merchant/);
});

const WITH_ACTOR = () =>
  JSON.stringify({
    success: true,
    data: {
      returnNumber: 'R1',
      timeline: [
        {
          id: 'e1',
          at: new Date(Date.now() - 4 * 3_600_000).toISOString(),
          action: 'return.approved',
          details: {},
          actorName: 'QA Launch',
          actorRole: 'store_admin',
        },
      ],
    },
  });

it('Arabic: the actor role is in Arabic with a space before it, and the age is in Arabic, not "4h ago"', async () => {
  document.documentElement.lang = 'ar';
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => reply(200, WITH_ACTOR()))
  );
  const { container } = show('ar');
  toggle();
  await screen.findByText(/QA Launch/);
  const text = container.textContent ?? '';
  expect(text).toContain('QA Launch (مدير متجر)');
  expect(text).not.toContain('store admin');
  expect(text).not.toMatch(/\bago\b|\dh\b/);
  expect(text).toMatch(/قبل/);
});

it('English: the role is worded with a space and the age reads "4 hours ago"', async () => {
  document.documentElement.lang = 'en';
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => reply(200, WITH_ACTOR()))
  );
  const { container } = show('en');
  toggle();
  await screen.findByText(/QA Launch/);
  const text = container.textContent ?? '';
  expect(text).toContain('QA Launch (store admin)');
  expect(text).toContain('4 hours ago');
});
