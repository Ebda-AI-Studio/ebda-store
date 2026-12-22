// @vitest-environment jsdom
/** A save the server refuses on the account pages: the shopper's language and what to do, never the server's own text. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AnchorHTMLAttributes } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const RAW = 'Invalid input: expected string';
const h = vi.hoisted(() => ({
  code: 'VALIDATION_ERROR',
  user: { id: 'u1', email: 'a@b.c', firstName: 'Mona', lastName: 'Ali', phone: '+201001234567' },
}));
vi.mock('@/lib/api', () => {
  const none = async () => ({ success: false });
  const refuse = async () => ({ success: false, error: { code: h.code, message: RAW } });
  return {
    api: {
      getProfile: async () => ({ success: true, data: { user: h.user } }),
      getSmsConsent: none,
      get: none,
      put: refuse,
      post: refuse,
      updateProfile: refuse,
      changePassword: refuse,
    },
  };
});
vi.mock('../../contexts/LanguageContext', () => ({
  useLanguage: () => ({ t: (_en: string, ar: string) => ar, language: 'ar' }),
  translations: {},
}));
vi.mock('../../contexts/StoreContext', () => ({
  useStoreUrl: () => (p: string) => p,
  useStore: () => ({ store: { id: 'store-1' } }),
}));
vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ user: h.user, isAuthenticated: true, isLoading: false }),
}));
vi.mock('../../hooks/useLocalePrice', () => ({ useLocalePrice: () => String }));
vi.mock('../../components/PasskeysCard', () => ({ default: () => null }));
const router = { push: () => undefined };
vi.mock('next/navigation', async () =>
  (await import('./test-navigation')).navigationMock({ useRouter: () => router })
);
vi.mock('next/link', () => ({
  default: (p: AnchorHTMLAttributes<HTMLAnchorElement>) => <a {...p} />,
}));

import { ToastProvider } from '@ebda/ui';
import ProfileClient from './profile/ProfileClient';
import SettingsClient from './settings/SettingsClient';
import { newPasswordProblem, saveErrorText } from './save-error';

afterEach(cleanup);

describe('a refused save on the account pages', () => {
  it.each([
    ['profile', ProfileClient],
    ['settings', SettingsClient],
  ])('%s: Arabic words and the next step, never the server text', async (_name, Page) => {
    render(
      <ToastProvider>
        <Page />
      </ToastProvider>
    );
    const phone = (await screen.findByDisplayValue(h.user.phone)) as HTMLInputElement;
    fireEvent.submit(phone.form!);
    expect(
      (await screen.findAllByText('البيانات متحفظتش. راجع اللي كتبته وجرّب تاني.')).length
    ).toBeGreaterThan(0);
    expect(document.body.textContent).not.toContain(RAW);
  });

  it('each answer says what to do; an unknown code never leaks', () => {
    const en = (code?: string) => saveErrorText(code, e => e);
    expect(en('TOKEN_EXPIRED')).toContain('Sign in again');
    expect(en('NETWORK_ERROR')).toContain('Check your connection');
    expect(en('INVALID_PASSWORD')).toContain('Type it again');
    expect(en('ORDER_NOT_CANCELLABLE')).toContain('Contact the store');
    expect(en('ORDER_ALREADY_PAID')).toContain('refund');
    expect(en('SOMETHING_NEW')).toBe('This did not work. Try again.');
  });

  it('asks for exactly the password rules of the server', () => {
    const problem = (p: string) => newPasswordProblem(p, p, e => e);
    expect(newPasswordProblem('Abcdef1!', 'other', e => e)).toContain('do not match');
    expect(problem('Ab1!')).toContain('8 characters');
    expect(problem('abcdefg1!')).toContain('capital');
    expect(problem('ABCDEFG1!')).toContain('small');
    expect(problem('Abcdefgh!')).toContain('number');
    expect(problem('Abcdefgh1')).toContain('symbol');
    expect(problem('Abcdefgh1~')).toBeNull();
  });
});
