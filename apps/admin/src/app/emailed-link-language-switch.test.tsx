// @vitest-environment jsdom
/**
 * Changing the language on the emailed reset-password and verify-email pages must keep a valid link working.
 *
 * The page takes the one-time code out of the address bar on load and keeps it in memory only (never in a query,
 * storage, a cookie or a log). A full reload (the old switcher) threw that memory away, so a valid, one-time, 15 minute
 * link turned into «link not working» and the merchant had to ask for a new one. Now the switcher saves the language and
 * asks Next to re-render the page in place (router.refresh) while a link is live, so the code survives.
 *
 * jsdom note: this proves the switcher does not reload and that the same page instance still submits the code. A real
 * browser reload cannot be replayed here; the live check on the deployed pages is listed under "Not verified" in the PR.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

const { accountsFetch, push, replace, refresh, persistLocale, restorable } = vi.hoisted(() => ({
  accountsFetch: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  refresh: vi.fn(),
  persistLocale: vi.fn(),
  restorable: { value: null as 'ar' | 'en' | null },
}));

vi.mock('@/lib/auth', () => ({
  useAuth: () => ({ isAuthenticated: false, user: null, logout: () => undefined }),
}));
vi.mock('../lib/auth', () => ({ useAuth: () => ({ isAuthenticated: false }) }));
vi.mock('../lib/api', () => ({ apiPost: vi.fn() }));
vi.mock('../lib/accounts', () => ({
  accountsFetch,
  AccountsError: class AccountsError extends Error {
    constructor(
      public status: number,
      public code: string,
      message: string
    ) {
      super(message);
    }
  },
}));
vi.mock('@/i18n/locale-storage', () => ({
  persistLocale,
  restorableLocale: () => restorable.value,
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, replace, refresh }) }));
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('next/image', () => ({
  default: ({ alt }: { alt: string }) => <span role="img" aria-label={alt} />,
}));
vi.mock('@/i18n/useT', () => {
  const useT = (ns?: string) => (key: string) => `${ns ? `${ns}.` : ''}${key}`;
  return { useT };
});

import ResetPasswordPage from './reset-password/page';
import VerifyEmailPage from './verify-email/page';
import { forgetEmailedLink } from '../lib/emailed-link';

const EMAIL = 'owner@shop.test';
const CODE = '654321';
const LINK = `?email=${encodeURIComponent(EMAIL)}#code=${CODE}`;
const STRONG = 'N3w!Passw0rd';

const reload = vi.fn();
const realLocation = window.location;

function visit(path: string) {
  window.history.pushState({}, '', `${path}${LINK}`);
}

function renderPage(page: 'reset' | 'verify') {
  return render(
    <NextIntlClientProvider locale="en" messages={{}}>
      {page === 'reset' ? <ResetPasswordPage /> : <VerifyEmailPage />}
    </NextIntlClientProvider>
  );
}

beforeEach(() => {
  // the real location (read live, so history.replaceState is seen), except `reload`, which jsdom cannot spy on
  const fake: Record<string, unknown> = { reload };
  for (const key of [
    'href',
    'search',
    'hash',
    'pathname',
    'origin',
    'host',
    'hostname',
    'protocol',
  ])
    Object.defineProperty(fake, key, {
      get: () => (realLocation as unknown as Record<string, unknown>)[key],
    });
  Object.defineProperty(window, 'location', { configurable: true, value: fake });
});

afterEach(() => {
  cleanup();
  forgetEmailedLink('/reset-password');
  forgetEmailedLink('/verify-email');
  Object.defineProperty(window, 'location', { configurable: true, value: realLocation });
  restorable.value = null;
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

/** Nothing the page can write to keeps the code. */
function expectCodeNowhere(spies: Array<ReturnType<typeof vi.spyOn>>) {
  expect(window.location.href).not.toContain(CODE);
  expect(document.cookie).not.toContain(CODE);
  expect(JSON.stringify({ ...localStorage })).not.toContain(CODE);
  expect(JSON.stringify({ ...sessionStorage })).not.toContain(CODE);
  for (const spy of spies) expect(JSON.stringify(spy.mock.calls)).not.toContain(CODE);
}

describe('reset-password: the language switch keeps a live link working', () => {
  it('saves the language, re-renders in place (no reload) and the same code still resets the password', async () => {
    const logs = [
      vi.spyOn(console, 'log').mockImplementation(() => undefined),
      vi.spyOn(console, 'warn').mockImplementation(() => undefined),
      vi.spyOn(console, 'error').mockImplementation(() => undefined),
    ];
    accountsFetch.mockResolvedValue({ ok: true });
    visit('/reset-password');
    renderPage('reset');
    const password = await screen.findByLabelText('auth.reset.password');
    fireEvent.change(password, { target: { value: 'abc' } });

    fireEvent.click(screen.getByTestId('language-toggle'));

    expect(persistLocale).toHaveBeenCalledWith('ar');
    expect(reload).not.toHaveBeenCalled();
    expect(refresh).toHaveBeenCalledTimes(1);

    fireEvent.change(screen.getByLabelText('auth.reset.password'), { target: { value: STRONG } });
    fireEvent.change(screen.getByLabelText('auth.reset.confirm'), { target: { value: STRONG } });
    fireEvent.click(screen.getByRole('button', { name: 'auth.reset.submit' }));
    await waitFor(() =>
      expect(accountsFetch).toHaveBeenCalledWith('/password/reset', {
        json: { email: EMAIL, code: CODE, newPassword: STRONG },
      })
    );
    expectCodeNowhere(logs);
  });

  it('a purged language cookie restored on arrival does not reload the page out from under the link', async () => {
    restorable.value = 'ar';
    visit('/reset-password');
    renderPage('reset');
    await screen.findByLabelText('auth.reset.password');
    expect(persistLocale).toHaveBeenCalledWith('ar');
    expect(reload).not.toHaveBeenCalled();
    expect(refresh).toHaveBeenCalled();
    expect(screen.queryByText('auth.reset.invalidTitle')).toBeNull();
  });

  it('with no link on the page the switch still reloads, as before', async () => {
    window.history.pushState({}, '', '/reset-password');
    renderPage('reset');
    await screen.findByText('auth.reset.invalidTitle');
    fireEvent.click(screen.getByTestId('language-toggle'));
    expect(reload).toHaveBeenCalledTimes(1);
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe('verify-email: the language switch keeps a live link working', () => {
  it('saves the language, re-renders in place (no reload) and the same code still verifies', async () => {
    const logs = [
      vi.spyOn(console, 'log').mockImplementation(() => undefined),
      vi.spyOn(console, 'warn').mockImplementation(() => undefined),
      vi.spyOn(console, 'error').mockImplementation(() => undefined),
    ];
    accountsFetch.mockResolvedValue({ verified: true });
    visit('/verify-email');
    renderPage('verify');
    const password = await screen.findByLabelText('onboarding.verify.password');

    fireEvent.click(screen.getByTestId('language-toggle'));

    expect(persistLocale).toHaveBeenCalledWith('ar');
    expect(reload).not.toHaveBeenCalled();
    expect(refresh).toHaveBeenCalledTimes(1);

    fireEvent.change(password, { target: { value: STRONG } });
    fireEvent.click(screen.getByRole('button', { name: 'onboarding.verify.verifyButton' }));
    await waitFor(() =>
      expect(accountsFetch).toHaveBeenCalledWith('/otp/verify', {
        json: { email: EMAIL, code: CODE, password: STRONG },
      })
    );
    expectCodeNowhere(logs);
  });

  it('a purged language cookie restored on arrival does not reload the page out from under the link', async () => {
    restorable.value = 'ar';
    visit('/verify-email');
    renderPage('verify');
    await screen.findByLabelText('onboarding.verify.password');
    expect(reload).not.toHaveBeenCalled();
    expect(refresh).toHaveBeenCalled();
  });
});
