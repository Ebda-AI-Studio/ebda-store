// @vitest-environment jsdom
/**
 * Signing in before the email is confirmed. The new link is offered after "not confirmed" and after "wrong email or
 * password" (a fresh sign-up can meet either), the same for every address, and after no other refusal.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SignInError, type SignInMessageKey } from '../../lib/sign-in-error';

const h = vi.hoisted(() => ({ login: vi.fn(), apiPost: vi.fn() }));
vi.mock('next-intl', () => {
  const t = Object.assign((key: string) => key, { has: () => true });
  return { useTranslations: () => t, useLocale: () => 'en' };
});
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }) }));
vi.mock('next/image', () => ({ default: () => null }));
vi.mock('../../lib/api', () => ({ apiPost: h.apiPost }));
vi.mock('../../lib/auth', () => ({
  useAuth: () => ({ login: h.login, isLoading: false, isAuthenticated: false }),
  postLoginDestination: () => '/',
}));
vi.mock('../../lib/passkeys', () => ({
  passkeysSupported: () => false,
  passkeyAutofillSupported: async () => false,
  isPasskeyCancel: () => true,
}));

import LoginPage from './page';

beforeEach(() => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

async function refusedWith(key: SignInMessageKey) {
  h.login.mockRejectedValue(new SignInError(key, key));
  const { container } = render(<LoginPage />);
  fireEvent.change(container.querySelector('#email')!, { target: { value: 'mona@shop.test' } });
  fireEvent.change(container.querySelector('#password')!, { target: { value: 'Str0ng!Pass' } });
  fireEvent.submit(container.querySelector('form')!);
  await screen.findByText(key);
}

describe('sign-in with an unconfirmed email', () => {
  it.each(['emailNotVerified', 'invalidCredentials'] as const)(
    '%s offers a new link to the typed address',
    async key => {
      h.apiPost.mockResolvedValue({ data: {}, error: null });
      await refusedWith(key);
      expect(!!screen.queryByText('justSignedUp')).toBe(key === 'invalidCredentials');
      fireEvent.click(screen.getByRole('button', { name: 'resend' }));
      expect(await screen.findByText('resent')).toBeTruthy();
      expect(h.apiPost).toHaveBeenCalledWith('/api/v1/auth/merchant/resend-verification', {
        email: 'mona@shop.test',
      });
    }
  );

  it.each(['tooManyAttempts', 'serverError'] as const)('%s does not offer it', async key => {
    await refusedWith(key);
    expect(screen.queryByTestId('confirm-email-help')).toBeNull();
  });
});
