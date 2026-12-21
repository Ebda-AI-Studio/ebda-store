// @vitest-environment jsdom
/**
 * PostHog stays off the emailed sign-in pages (shopper reset-password and verify-email, with or without /ar or /en) and off any
 * page whose address carries a credential in the #fragment. A harmless page still gets it. The decision reads the path and the fragment only, never the host (see fragment-token-scrub.test.ts for both host classes).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render } from '@testing-library/react';

const { init, posthog } = vi.hoisted(() => {
  const init = vi.fn();
  return {
    init,
    posthog: {
      __loaded: false,
      init,
      get_distinct_id: vi.fn(),
      get_session_id: vi.fn(),
      capture: vi.fn(),
    },
  };
});
vi.mock('posthog-js', () => ({ default: posthog }));
vi.mock('@sentry/nextjs', () => ({ setTag: vi.fn(), setContext: vi.fn() }));
// The provider waits for an idle page before loading; here that wait is immediate, so a negative case can wait too.
vi.mock('../lib/client-telemetry', () => ({
  afterLoadIdle: (run: () => void) => void setTimeout(run, 0),
  withSentry: vi.fn(),
}));
const nav = vi.hoisted(() => ({ pathname: '/' }));
vi.mock('next/navigation', () => ({ usePathname: () => nav.pathname }));
vi.mock('../lib/posthog-purge', () => ({ purgePostHogStorage: vi.fn() }));
vi.mock('../contexts/ConsentContext', () => ({
  useConsent: () => ({ consent: { marketing: true, analytics: true } }),
}));

import { PostHogProvider } from './PostHogProvider';

/** Long enough for the idle wait and the library import to have run, had the provider asked for them. */
const settled = () => new Promise(r => setTimeout(r, 50));

/** The library is loaded after the page is idle, so the start is awaited. */
const started = () => vi.waitFor(() => expect(init).toHaveBeenCalledTimes(1));

function open(pathAndHash: string) {
  window.history.replaceState(null, '', pathAndHash);
  nav.pathname = window.location.pathname;
  expect(window.location.pathname + window.location.search + window.location.hash).toBe(
    pathAndHash
  );
}

describe('PostHogProvider on the sign-in pages', () => {
  beforeEach(() => {
    init.mockClear();
    posthog.__loaded = false;
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_KEY', 'phc_test');
  });

  it.each([
    '/en/auth/reset-password#token=abc',
    '/ar/auth/verify-email#token=abc',
    '/auth/reset-password',
    '/en/products/x#token=abc',
  ])('does not start on %s', async path => {
    open(path);
    const view = render(<PostHogProvider>x</PostHogProvider>);
    await settled();
    expect(init).not.toHaveBeenCalled();
    // control: on a clean page the same wait does see the start, so it was long enough above
    // (another path than every row: the provider only tries again when the pathname changes)
    open('/en/cart');
    view.rerender(<PostHogProvider>x</PostHogProvider>);
    await settled();
    expect(init).toHaveBeenCalledTimes(1);
  });

  it('starts on an ordinary page, and a harmless fragment does not block it', async () => {
    open('/en/products/x#reviews');
    render(<PostHogProvider>x</PostHogProvider>);
    await started();
  });

  it('drops any capture made while the address is a sign-in page, and scrubs a clean one', async () => {
    open('/en/products/x#reviews');
    render(<PostHogProvider>x</PostHogProvider>);
    await started();
    const beforeSend = init.mock.calls[0]![1].before_send as (c: unknown) => unknown;
    const cap = {
      event: '$pageview',
      properties: { $current_url: 'https://s.ebda.app/en/products/x' },
    };
    expect(beforeSend(cap)).toBeTruthy();
    open('/en/auth/reset-password#token=abc');
    expect(beforeSend(cap)).toBeNull();
  });
});

describe('PostHogProvider: only sign-in and token pages are blocked, and a clean page retries', () => {
  beforeEach(() => {
    init.mockClear();
    posthog.__loaded = false;
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_KEY', 'phc_test');
  });

  it('starts after an in-app navigation from a blocked page to a clean one', async () => {
    open('/en/auth/reset-password#token=abc');
    const view = render(<PostHogProvider>x</PostHogProvider>);
    expect(init).not.toHaveBeenCalled();
    // the shopper moves on inside the app (no reload): the provider tries again
    open('/en/products/x');
    view.rerender(<PostHogProvider>x</PostHogProvider>);
    await started();
  });

  it.each(['/en/cart?restore=abc123', '/en/search?q=lamp', '/en/products/x?utm_source=meta'])(
    'does not block %s (those addresses stay scrubbed, analytics keeps running)',
    async path => {
      open(path);
      render(<PostHogProvider>x</PostHogProvider>);
      await started();
    }
  );

  it.each([
    '/checkout/success?orderId=o1&merchantOrderId=m1&paymentStatus=SUCCESS&signature=9f2c1ab&cardDataToken=ct_1',
    '/checkout/success?id=1&success=true&hmac=ab12',
    '/en/unsubscribe?token=abc',
  ])('a query is never a block here (values stay scrubbed): %s', async path => {
    open(path);
    render(<PostHogProvider>x</PostHogProvider>);
    await started();
  });
});
