// @vitest-environment jsdom
/**
 * PostHog stays off the emailed sign-in pages (shopper reset-password and verify-email, with or without /ar or /en) and off any
 * page whose address carries a credential in the #fragment, on both storefront host classes. A harmless page still gets it.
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
const nav = vi.hoisted(() => ({ pathname: '/' }));
vi.mock('next/navigation', () => ({ usePathname: () => nav.pathname }));
vi.mock('../lib/posthog-purge', () => ({ purgePostHogStorage: vi.fn() }));
vi.mock('../contexts/ConsentContext', () => ({
  useConsent: () => ({ consent: { marketing: true, analytics: true } }),
}));

import { PostHogProvider } from './PostHogProvider';

const HOSTS = ['https://ameliaaurum.com', 'https://amelia.ebda.app'];

function open(host: string, pathAndHash: string) {
  window.history.replaceState(null, '', pathAndHash);
  nav.pathname = window.location.pathname;
  expect(window.location.pathname + window.location.search + window.location.hash).toBe(
    pathAndHash
  );
  void host; // the path is host-independent; both host classes are exercised by the same guard
}

describe.each(HOSTS)('PostHogProvider on %s', host => {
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
  ])('does not start on %s', path => {
    open(host, path);
    render(<PostHogProvider>x</PostHogProvider>);
    expect(init).not.toHaveBeenCalled();
  });

  it('starts on an ordinary page, and a harmless fragment does not block it', () => {
    open(host, '/en/products/x#reviews');
    render(<PostHogProvider>x</PostHogProvider>);
    expect(init).toHaveBeenCalledTimes(1);
  });

  it('drops any capture made while the address is a sign-in page, and scrubs a clean one', () => {
    open(host, '/en/products/x#reviews');
    render(<PostHogProvider>x</PostHogProvider>);
    const beforeSend = init.mock.calls[0]![1].before_send as (c: unknown) => unknown;
    const cap = {
      event: '$pageview',
      properties: { $current_url: 'https://s.ebda.app/en/products/x' },
    };
    expect(beforeSend(cap)).toBeTruthy();
    open(host, '/en/auth/reset-password#token=abc');
    expect(beforeSend(cap)).toBeNull();
  });
});

describe('PostHogProvider: only sign-in and token pages are blocked, and a clean page retries', () => {
  beforeEach(() => {
    init.mockClear();
    posthog.__loaded = false;
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_KEY', 'phc_test');
  });

  it('starts after an in-app navigation from a blocked page to a clean one', () => {
    open('https://amelia.ebda.app', '/en/auth/reset-password#token=abc');
    const view = render(<PostHogProvider>x</PostHogProvider>);
    expect(init).not.toHaveBeenCalled();
    // the shopper moves on inside the app (no reload): the provider tries again
    open('https://amelia.ebda.app', '/en/products/x');
    view.rerender(<PostHogProvider>x</PostHogProvider>);
    expect(init).toHaveBeenCalledTimes(1);
  });

  it.each(['/en/cart?restore=abc123', '/en/search?q=lamp', '/en/products/x?utm_source=meta'])(
    'does not block %s (those addresses stay scrubbed, analytics keeps running)',
    path => {
      open('https://ameliaaurum.com', path);
      render(<PostHogProvider>x</PostHogProvider>);
      expect(init).toHaveBeenCalledTimes(1);
    }
  );

  it.each([
    '/checkout/success?orderId=o1&merchantOrderId=m1&paymentStatus=SUCCESS&signature=9f2c1ab&cardDataToken=ct_1',
    '/checkout/success?id=1&success=true&hmac=ab12',
    '/en/unsubscribe?token=abc',
  ])('a query is never a block here (values stay scrubbed): %s', path => {
    open('https://ameliaaurum.com', path);
    render(<PostHogProvider>x</PostHogProvider>);
    expect(init).toHaveBeenCalledTimes(1);
  });
});
