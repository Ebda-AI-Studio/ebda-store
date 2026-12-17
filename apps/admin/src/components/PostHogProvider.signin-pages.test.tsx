// @vitest-environment jsdom
/**
 * Owner-app PostHog stays off the emailed reset / verify / invite pages and any address that carries a credential in the
 * #fragment, drops a capture made on one, and starts once the owner moves to a clean page inside the app.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { EBDA_CONSENT_COOKIE, serializeConsent } from '@ebda/shared';

const { init, nav } = vi.hoisted(() => ({ init: vi.fn(), nav: { pathname: '/' } }));
vi.mock('posthog-js', () => ({
  default: { __loaded: false, init, get_distinct_id: vi.fn(), get_session_id: vi.fn() },
}));
vi.mock('@sentry/nextjs', () => ({ setTag: vi.fn(), setContext: vi.fn() }));
vi.mock('next/navigation', () => ({ usePathname: () => nav.pathname }));

import { PostHogProvider } from './PostHogProvider';

function open(path: string) {
  window.history.replaceState(null, '', path);
  nav.pathname = window.location.pathname;
}

beforeEach(() => {
  init.mockClear();
  vi.stubEnv('NEXT_PUBLIC_POSTHOG_KEY', 'phc_test');
  document.cookie = `${EBDA_CONSENT_COOKIE}=${serializeConsent({ analytics: true, marketing: false })}; path=/`;
});
afterEach(() => {
  document.cookie = `${EBDA_CONSENT_COOKIE}=; path=/; max-age=0`;
  window.history.replaceState(null, '', '/');
});

describe('admin PostHogProvider and the emailed owner links', () => {
  it.each([
    '/reset-password?email=a%40b.test#code=482913',
    '/verify-email?email=a%40b.test#code=482913',
    '/accept-invite#token=abc',
    '/reset-password',
    '/users#token=abc',
  ])('does not start on %s', async path => {
    open(path);
    render(<PostHogProvider>x</PostHogProvider>);
    await new Promise(r => setTimeout(r, 30));
    expect(init).not.toHaveBeenCalled();
  });

  it('starts on an ordinary page, and drops a capture made once the address is a sign-in page', async () => {
    open('/users');
    render(<PostHogProvider>x</PostHogProvider>);
    await waitFor(() => expect(init).toHaveBeenCalledTimes(1));
    const beforeSend = init.mock.calls[0]![1].before_send as (c: unknown) => unknown;
    const cap = { event: '$pageview', properties: { $current_url: 'https://s.ebda.app/users' } };
    expect(beforeSend(cap)).toBeTruthy();
    open('/reset-password#code=482913');
    expect(beforeSend(cap)).toBeNull();
  });

  it('starts after the owner moves from a blocked page to a clean one inside the app', async () => {
    open('/reset-password#code=482913');
    const view = render(<PostHogProvider>x</PostHogProvider>);
    await new Promise(r => setTimeout(r, 30));
    expect(init).not.toHaveBeenCalled();
    open('/users');
    view.rerender(<PostHogProvider>x</PostHogProvider>);
    await waitFor(() => expect(init).toHaveBeenCalledTimes(1));
  });
});
