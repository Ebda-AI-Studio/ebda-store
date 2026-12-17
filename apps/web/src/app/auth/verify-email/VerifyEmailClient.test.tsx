// @vitest-environment jsdom
/**
 * #2162: a throttled (or unreachable) verification is NOT an invalid link —
 * it must not say "Invalid Link" and must offer to retry the same token.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render, cleanup, fireEvent, screen, act } from '@testing-library/react';

const lang = { language: 'en' as 'en' | 'ar' };
vi.mock('../../../contexts/LanguageContext', () => ({
  useLanguage: () => ({
    language: lang.language,
    isRtl: lang.language === 'ar',
    t: (en: string, ar: string) => (lang.language === 'ar' ? ar : en),
  }),
}));
vi.mock('../../../contexts/StoreContext', () => ({ useStoreUrl: () => (p: string) => p }));
vi.mock('../../../components', () => ({
  MinimalChrome: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

import VerifyEmailClient from './VerifyEmailClient';
import { resetEmailedTokenState } from '../../../lib/emailed-token';

function jsonRes(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

const ORIGINAL_FETCH = globalThis.fetch;
beforeEach(() => {
  lang.language = 'en';
  window.history.replaceState({}, '', '/auth/verify-email?token=tok123');
});
afterEach(() => {
  cleanup();
  resetEmailedTokenState();
  globalThis.fetch = ORIGINAL_FETCH;
});

async function mount() {
  await act(async () => {
    render(<VerifyEmailClient />);
  });
}

describe('VerifyEmailClient after a successful verification', () => {
  it('a refresh or a language switch that loads the page again shows "Email Verified!", not "Invalid Link"', async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(jsonRes(200, { success: true, data: {} })) as never;
    await mount();
    expect(screen.getByText('Email Verified!')).toBeTruthy();
    cleanup();
    // the page loads again: a clean address bar, no token, a fresh module state (a real reload)
    resetEmailedTokenState();
    window.history.replaceState(window.history.state, '', '/auth/verify-email'); // a real refresh keeps this entry's state
    globalThis.fetch = vi.fn() as never;
    await mount();
    expect(screen.queryByText('Invalid Link')).toBeNull();
    expect(screen.getByText('Email Verified!')).toBeTruthy();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('a visit with no token and no earlier success still says the link is missing', async () => {
    window.history.replaceState({}, '', '/auth/verify-email');
    await mount();
    expect(screen.getByText('Invalid Link')).toBeTruthy();
  });
});

describe('VerifyEmailClient', () => {
  it('rate-limited: no "Invalid Link", and Try again re-posts the same token', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonRes(429, { success: false, error: { code: 'RATE_LIMITED', message: 'Too many' } })
      )
      .mockResolvedValueOnce(jsonRes(200, { success: true, data: {} }));
    globalThis.fetch = fetchMock as never;

    await mount();

    expect(screen.queryByText('Invalid Link')).toBeNull();
    expect(screen.getByText('Too many attempts')).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ token: 'tok123' });
    expect(screen.getByText('Email Verified!')).toBeTruthy();
  });

  it('rate-limited in Arabic renders the Arabic heading', async () => {
    lang.language = 'ar';
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(
        jsonRes(429, { success: false, error: { code: 'RATE_LIMITED', message: 'x' } })
      ) as never;

    await mount();

    expect(screen.getByText('محاولات كتير')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'جرّب تاني' })).toBeTruthy();
  });

  it('a network failure is retryable too, not an invalid link', async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new TypeError('fetch failed')) as never;

    await mount();

    expect(screen.queryByText('Invalid Link')).toBeNull();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('the mailed link carries the token in the #fragment: it verifies and the address bar is clean at once', async () => {
    window.history.replaceState({}, '', '/en/auth/verify-email#token=frag456');
    const fetchMock = vi.fn().mockResolvedValue(jsonRes(200, { success: true, data: {} }));
    globalThis.fetch = fetchMock as never;

    await mount();

    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ token: 'frag456' });
    expect(window.location.href).not.toContain('frag456');
    expect(window.location.hash).toBe('');
    expect(screen.getByText('Email Verified!')).toBeTruthy();
  });

  it('a link mailed BEFORE the move (?token=) still verifies until it expires, and leaves the address bar at once', async () => {
    window.history.replaceState({}, '', '/en/auth/verify-email?token=old789');
    const fetchMock = vi.fn().mockResolvedValue(jsonRes(200, { success: true, data: {} }));
    globalThis.fetch = fetchMock as never;

    await mount();

    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ token: 'old789' });
    expect(window.location.search).toBe('');
    expect(window.location.href).not.toContain('old789');
  });

  it('Try again after a throttle posts the same token although the address bar is already clean', async () => {
    window.history.replaceState({}, '', '/en/auth/verify-email#token=again1');
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonRes(429, { success: false, error: { code: 'RATE_LIMITED', message: 'x' } })
      )
      .mockResolvedValueOnce(jsonRes(200, { success: true, data: {} }));
    globalThis.fetch = fetchMock as never;

    await mount();
    expect(window.location.href).not.toContain('again1');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    });

    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ token: 'again1' });
    expect(screen.getByText('Email Verified!')).toBeTruthy();
  });

  it('a genuinely invalid token still says Invalid Link, with no retry', async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(
        jsonRes(400, { success: false, error: { code: 'TOKEN_INVALID', message: 'Invalid' } })
      ) as never;

    await mount();

    expect(screen.getByText('Invalid Link')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });
});

describe('a reload loses the link: the copy says to open the email again', () => {
  const throttled = () =>
    vi
      .fn()
      .mockResolvedValue(
        jsonRes(429, { success: false, error: { code: 'RATE_LIMITED', message: 'x' } })
      ) as never;

  it.each([
    ['en', /open the link from your email again/],
    ['ar', /افتح الرابط من الإيميل تاني/],
  ] as const)('wait-and-retry in %s', async (language, text) => {
    lang.language = language;
    globalThis.fetch = throttled();
    await mount();
    expect(screen.getByRole('status').textContent).toMatch(text);
  });

  it.each([
    ['en', /Open the link from your email again/],
    ['ar', /افتح الرابط من الإيميل تاني/],
  ] as const)('no token in %s', async (language, text) => {
    lang.language = language;
    window.history.replaceState({}, '', '/auth/verify-email');
    await mount();
    expect(screen.getByText(text)).toBeTruthy();
  });
});
