// @vitest-environment jsdom
/**
 * Merchant sign-in by e-mailed code (canon decision 46, AUTH-PASSKEY-1): the sign-in page offers the code, moves to a code
 * step for ANY address (the request is blind), signs in with the code, hands an authenticator holder to the existing MFA
 * step, and lets the person resend or go back. The backend is apps/accounts `/login/code/*` (tested there on workerd).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SIGN_IN_CODE_TTL_MINUTES, promisedTime } from '@ebda/shared';

const h = vi.hoisted(() => ({
  requestLoginCode: vi.fn(),
  loginWithCode: vi.fn(),
  completeMfaLogin: vi.fn(),
}));

vi.mock('next-intl', () => {
  const t = Object.assign(
    (key: string, vars?: Record<string, string>) =>
      vars ? `${key}:${Object.values(vars).join(',')}` : key,
    { has: () => true }
  );
  return { useTranslations: () => t, useLocale: () => 'en' };
});
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }) }));
vi.mock('next/image', () => ({ default: () => null }));
vi.mock('../../lib/auth', () => ({
  useAuth: () => ({
    login: vi.fn(),
    completeMfaLogin: h.completeMfaLogin,
    loginWithPasskey: vi.fn(),
    requestLoginCode: h.requestLoginCode,
    loginWithCode: h.loginWithCode,
    isLoading: false,
    isAuthenticated: false,
  }),
  postLoginDestination: () => '/',
}));
vi.mock('../../lib/passkeys', () => ({
  passkeysSupported: () => false,
  passkeyAutofillSupported: async () => false,
  isPasskeyCancel: () => true,
}));

import LoginPage from './page';

beforeEach(() => {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
  h.requestLoginCode.mockReset().mockResolvedValue(undefined);
  h.loginWithCode.mockReset().mockResolvedValue(undefined);
  h.completeMfaLogin.mockReset();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function toCodeStep(container: HTMLElement, address = 'owner@example.test') {
  fireEvent.change(container.querySelector('input[type="email"]') as HTMLInputElement, {
    target: { value: address },
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'codeLink' }));
  });
}

describe('admin login: e-mailed sign-in code', () => {
  it('asks for the email first, and sends nothing without one', async () => {
    render(<LoginPage />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'codeLink' }));
    });
    expect(screen.getByRole('alert').textContent).toBe('codeNeedsEmail');
    expect(h.requestLoginCode).not.toHaveBeenCalled();
  });

  it('requests a code for the typed address, then signs in with the 6 digits', async () => {
    const { container } = render(<LoginPage />);
    await toCodeStep(container, ' owner@example.test ');
    expect(h.requestLoginCode).toHaveBeenCalledWith('owner@example.test');
    expect(
      screen.getByText(
        `codeSubtitle:owner@example.test,${Object.values(promisedTime(SIGN_IN_CODE_TTL_MINUTES)).join(',')}`
      )
    ).toBeTruthy();

    const input = container.querySelector('#sign-in-code') as HTMLInputElement;
    const submit = screen.getByRole('button', { name: 'signIn' }) as HTMLButtonElement;
    fireEvent.change(input, { target: { value: '12 34-5' } });
    expect(input.value).toBe('12345');
    expect(submit.disabled).toBe(true); // 5 digits: not yet
    fireEvent.change(input, { target: { value: '123456' } });
    expect(submit.disabled).toBe(false);
    await act(async () => {
      fireEvent.submit(input.closest('form') as HTMLFormElement);
    });
    expect(h.loginWithCode).toHaveBeenCalledWith('owner@example.test', '123456');
  });

  it('an authenticator holder goes on to the existing MFA step with the challenge', async () => {
    h.loginWithCode.mockResolvedValue({ mfaRequired: true, challengeToken: 'ch-1' });
    const { container } = render(<LoginPage />);
    await toCodeStep(container);
    const input = container.querySelector('#sign-in-code') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '123456' } });
    await act(async () => {
      fireEvent.submit(input.closest('form') as HTMLFormElement);
    });
    expect(screen.getByText('mfaRequired')).toBeTruthy();
    const mfa = container.querySelector('#mfa-code') as HTMLInputElement;
    fireEvent.change(mfa, { target: { value: '654321' } });
    await act(async () => {
      fireEvent.submit(mfa.closest('form') as HTMLFormElement);
    });
    expect(h.completeMfaLogin).toHaveBeenCalledWith('ch-1', '654321');
  });

  it('a refused code shows the error and clears the field; resend asks again; back returns to the password form', async () => {
    h.loginWithCode.mockRejectedValue(new Error('invalidCode'));
    const { container } = render(<LoginPage />);
    await toCodeStep(container);
    const input = container.querySelector('#sign-in-code') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '000000' } });
    await act(async () => {
      fireEvent.submit(input.closest('form') as HTMLFormElement);
    });
    expect(screen.getByRole('alert').textContent).toBe('invalidCode');
    expect((container.querySelector('#sign-in-code') as HTMLInputElement).value).toBe('');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'codeResend' }));
    });
    expect(h.requestLoginCode).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('status').textContent).toBe('codeResent');

    fireEvent.click(screen.getByRole('button', { name: 'codeBack' }));
    expect(container.querySelector('input[type="password"]')).toBeTruthy();
  });
});
