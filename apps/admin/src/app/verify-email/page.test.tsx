// @vitest-environment jsdom
/**
 * Verify-email page (identity service): the emailed link carries the address in the query and a one-time code in the
 * fragment; verifying also needs the password chosen at signup, so the page asks for it and POSTs once per submit.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

const { accountsFetch, apiPost } = vi.hoisted(() => ({ accountsFetch: vi.fn(), apiPost: vi.fn() }));
vi.mock('../../lib/api', () => ({ apiPost }));
vi.mock('../../lib/accounts', () => ({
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
const { authRef, push } = vi.hoisted(() => ({
  authRef: {
    value: { isAuthenticated: false } as {
      isAuthenticated: boolean;
      user?: { platformAdmin?: boolean };
    },
  },
  push: vi.fn(),
}));
vi.mock('../../lib/auth', () => ({ useAuth: () => authRef.value }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));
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

import VerifyEmailPage from './page';

const EMAIL = 'owner@shop.test';
const LINK = `?email=${encodeURIComponent(EMAIL)}#code=123456`;

function visit(search: string) {
  window.history.pushState({}, '', `/verify-email${search}`);
}

function renderPage() {
  return render(
    <NextIntlClientProvider locale="en" messages={{}}>
      <VerifyEmailPage />
    </NextIntlClientProvider>
  );
}

afterEach(() => {
  authRef.value = { isAuthenticated: false };
  cleanup();
  vi.clearAllMocks();
});

describe('verify-email page', () => {
  it.each([
    [
      'a platform admin with the two-step grant',
      { isAuthenticated: true, user: { platformAdmin: true } },
      '/',
    ],
    ['anyone else signed in', { isAuthenticated: true, user: {} }, '/onboarding'],
    ['a signed-out visitor', { isAuthenticated: false }, '/login?returnTo=%2Fonboarding'],
  ])('after confirming sends %s on to %s', async (_who, auth, dest) => {
    authRef.value = auth;
    visit(LINK);
    accountsFetch.mockResolvedValue({ verified: true });
    renderPage();
    fireEvent.change(await screen.findByLabelText('onboarding.verify.password'), {
      target: { value: 'Str0ng!Passw0rd' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'onboarding.verify.verifyButton' }));
    await screen.findByText('onboarding.verify.successTitle');
    fireEvent.click(screen.getByRole('button', { name: 'onboarding.verify.continue' }));
    expect(push).toHaveBeenCalledWith(dest);
  });

  it('strips the address and code from the address bar, asks for the password, then verifies once', async () => {
    visit(LINK);
    accountsFetch.mockResolvedValue({ verified: true });
    renderPage();
    const pw = await screen.findByLabelText('onboarding.verify.password');
    expect(window.location.search).toBe('');
    expect(window.location.hash).toBe('');
    expect(accountsFetch).not.toHaveBeenCalled(); // nothing is sent until the visitor types the password
    fireEvent.change(pw, { target: { value: 'Str0ng!Passw0rd' } });
    fireEvent.click(screen.getByRole('button', { name: 'onboarding.verify.verifyButton' }));
    expect(await screen.findByText('onboarding.verify.successTitle')).toBeTruthy();
    expect(accountsFetch).toHaveBeenCalledTimes(1);
    expect(accountsFetch).toHaveBeenCalledWith('/otp/verify', {
      json: { email: EMAIL, code: '123456', password: 'Str0ng!Passw0rd' },
    });
  });

  it('a REMOUNT after the address bar was cleaned keeps the password form and verifies with the original link (2026-11-18)', async () => {
    visit(LINK);
    accountsFetch.mockResolvedValue({ verified: true });
    const first = renderPage();
    await screen.findByLabelText('onboarding.verify.password');
    first.unmount(); // Next re-creates the page for the cleaned URL
    renderPage();
    const pw = await screen.findByLabelText('onboarding.verify.password');
    fireEvent.change(pw, { target: { value: 'Str0ng!Passw0rd' } });
    fireEvent.click(screen.getByRole('button', { name: 'onboarding.verify.verifyButton' }));
    expect(await screen.findByText('onboarding.verify.successTitle')).toBeTruthy();
    expect(accountsFetch).toHaveBeenCalledWith('/otp/verify', {
      json: { email: EMAIL, code: '123456', password: 'Str0ng!Passw0rd' },
    });
  });

  it('PRE-8: the password step says what to do when the link was opened on another device (reset also confirms)', async () => {
    visit(LINK);
    renderPage();
    await screen.findByLabelText('onboarding.verify.password');
    expect(screen.getByTestId('verify-password-hint').textContent).toBe(
      'onboarding.verify.passwordHint'
    );
    expect(
      screen.getByRole('link', { name: 'onboarding.verify.forgotPassword' }).getAttribute('href')
    ).toBe('/forgot-password');
  });

  it('PRE-8: the hint copy exists in Arabic and English and points at the forgot-password link', async () => {
    const ar = (await import('../../i18n/messages/ar.json')).default.onboarding.verify;
    const en = (await import('../../i18n/messages/en.json')).default.onboarding.verify;
    expect(ar.passwordHint).toContain(ar.forgotPassword);
    expect(en.passwordHint).toContain(en.forgotPassword);
  });

  it('a wrong password keeps the form with a message and offers forgot-password', async () => {
    visit(LINK);
    const { AccountsError } = await import('../../lib/accounts');
    accountsFetch.mockRejectedValue(new AccountsError(400, 'INVALID_CODE', 'x'));
    renderPage();
    fireEvent.change(await screen.findByLabelText('onboarding.verify.password'), {
      target: { value: 'nope' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'onboarding.verify.verifyButton' }));
    expect(await screen.findByText('onboarding.verify.wrongPassword')).toBeTruthy();
    expect(
      screen.getByText('onboarding.verify.forgotPassword').closest('a')?.getAttribute('href')
    ).toBe('/forgot-password');
  });

  it.each([[''], ['?email=a%40b.test'], ['#code=123456'], ['?email=a%40b.test#code=12']])(
    'an incomplete link (%s) never calls the identity service',
    async search => {
      visit(search);
      renderPage();
      expect(await screen.findByText('onboarding.verify.missing')).toBeTruthy();
      await waitFor(() => expect(accountsFetch).not.toHaveBeenCalled());
    }
  );
});

describe('verify-email page, throttled (UX:S-5)', () => {
  it('a 429 on verify names the rate limit', async () => {
    visit(LINK);
    const { AccountsError } = await import('../../lib/accounts');
    accountsFetch.mockRejectedValue(new AccountsError(429, 'THROTTLED', 'x'));
    renderPage();
    fireEvent.change(await screen.findByLabelText('onboarding.verify.password'), {
      target: { value: 'Str0ng!Passw0rd' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'onboarding.verify.verifyButton' }));
    expect(await screen.findByText('onboarding.verify.rateLimited')).toBeTruthy();
  });

  it('a 429 on resend says so instead of claiming the link was sent', async () => {
    visit('');
    apiPost.mockResolvedValue({ error: { code: 'RATE_LIMITED', status: 429, message: 'x' } });
    renderPage();
    await screen.findByText('onboarding.verify.missing');
    fireEvent.change(screen.getByLabelText('onboarding.verify.email'), {
      target: { value: 'a@b.test' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'onboarding.verify.resend' }));
    // its own text: the resend limit lasts longer than the one on wrong codes
    expect(await screen.findByText('onboarding.verify.resendLimited')).toBeTruthy();
    expect(screen.queryByText('onboarding.verify.rateLimited')).toBeNull();
    expect(screen.queryByText('onboarding.verify.resent')).toBeNull();
  });
});

describe('verify-email page, the resend button', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('rests for 60 seconds after "Sent"; another address starts fresh', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    visit(`?email=${encodeURIComponent(EMAIL)}`);
    apiPost.mockResolvedValue({ data: {}, error: null });
    renderPage();
    const button = () => screen.getByRole('button', { name: 'onboarding.verify.resend' });
    await act(async () => fireEvent.click(button()));
    expect(screen.getByText('onboarding.verify.resent')).toBeTruthy();
    expect(button()).toHaveProperty('disabled', true);
    act(() => void vi.advanceTimersByTime(59_000));
    expect(button()).toHaveProperty('disabled', true);
    act(() => void vi.advanceTimersByTime(1_000));
    expect(button()).toHaveProperty('disabled', false);

    await act(async () => fireEvent.click(button()));
    expect(button()).toHaveProperty('disabled', true);
    fireEvent.change(screen.getByLabelText('onboarding.verify.email'), {
      target: { value: 'other@shop.test' },
    });
    expect(screen.queryByText('onboarding.verify.resent')).toBeNull();
    expect(button()).toHaveProperty('disabled', false);
  });
});

describe('verify-email page, the ways out of an expired link', () => {
  async function submitPassword() {
    fireEvent.change(await screen.findByLabelText('onboarding.verify.password'), {
      target: { value: 'Str0ng!Passw0rd' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'onboarding.verify.verifyButton' }));
  }

  it('an expired code (answered like a wrong password) offers a new link to the address of the mail', async () => {
    visit(LINK);
    const { AccountsError } = await import('../../lib/accounts');
    accountsFetch.mockRejectedValue(new AccountsError(400, 'INVALID_CODE', 'x'));
    apiPost.mockResolvedValue({ data: {}, error: null });
    renderPage();
    await submitPassword();
    fireEvent.click(await screen.findByRole('button', { name: 'onboarding.verify.resend' }));
    expect(await screen.findByText('onboarding.verify.resent')).toBeTruthy();
    expect(apiPost).toHaveBeenCalledWith('/api/v1/auth/merchant/resend-verification', {
      email: EMAIL,
    });
  });

  it('the error state has the address filled in, the new link as its button, the new password as a link', async () => {
    visit(LINK);
    const { AccountsError } = await import('../../lib/accounts');
    accountsFetch.mockRejectedValue(new AccountsError(400, 'VALIDATION_ERROR', 'x'));
    renderPage();
    await submitPassword();
    expect(await screen.findByText('onboarding.verify.invalid')).toBeTruthy();
    expect(screen.getByLabelText('onboarding.verify.email')).toHaveProperty('value', EMAIL);
    expect(screen.getByRole('button', { name: 'onboarding.verify.resend' })).toHaveProperty(
      'disabled',
      false
    );
    expect(
      screen.getByRole('link', { name: 'onboarding.verify.otherWay' }).getAttribute('href')
    ).toBe('/forgot-password');
  });

  it.each(['INVALID_CODE', 'VALIDATION_ERROR'])(
    'a link opened again after it worked (%s) offers the way to sign in, whatever the address',
    async code => {
      visit(LINK);
      const { AccountsError } = await import('../../lib/accounts');
      accountsFetch.mockRejectedValue(new AccountsError(400, code, 'x'));
      renderPage();
      await submitPassword();
      const link = await screen.findByRole('link', { name: 'onboarding.verify.alreadyConfirmed' });
      expect(link.getAttribute('href')).toBe('/login');
    }
  );

  it('half a link still fills in the address', async () => {
    visit(`?email=${encodeURIComponent(EMAIL)}`);
    renderPage();
    await screen.findByText('onboarding.verify.missing');
    expect(screen.getByLabelText('onboarding.verify.email')).toHaveProperty('value', EMAIL);
  });

  it('a lost connection never claims that the link expired', async () => {
    visit(LINK);
    accountsFetch.mockRejectedValue(new TypeError('Failed to fetch'));
    renderPage();
    await submitPassword();
    expect(await screen.findByText('onboarding.verify.generic')).toBeTruthy();
    expect(screen.queryByText('onboarding.verify.invalid')).toBeNull();
  });
});
