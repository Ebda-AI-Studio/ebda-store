// @vitest-environment jsdom
/**
 * Row 3526: the account page while the sign-in cannot be checked. It says why it waits, and only a "no" from the server
 * leads to the sign-in page.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

const h = vi.hoisted(() => ({
  auth: {} as Record<string, unknown>,
  replace: vi.fn(),
  recheck: vi.fn(),
}));
vi.mock('next/navigation', () => ({
  usePathname: () => '/account',
  useRouter: () => ({ replace: h.replace }),
}));
vi.mock('../../contexts/LanguageContext', () => ({
  useLanguage: () => ({ language: 'en', t: (en: string) => en }),
}));
vi.mock('../../contexts/StoreContext', () => ({ useStoreUrl: () => (p: string) => p }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => h.auth }));
vi.mock('../../contexts/FeatureContext', () => ({
  useFeatures: () => ({ isEnabled: () => false }),
}));
vi.mock('../../hooks/useWallet', () => ({ useWallet: () => ({ wallet: null }) }));
vi.mock('../../hooks/useLoyaltyLink', () => ({ useLoyaltyLink: () => null }));
vi.mock('../../components', () => ({
  ShopChrome: (p: { children: ReactNode }) => <div>{p.children}</div>,
}));
vi.mock('../../components/StoreLink', () => ({ default: () => null }));

import AccountLayout from './layout';

const show = (auth: Record<string, unknown>) => {
  h.auth = {
    user: null,
    isAuthenticated: false,
    isLoading: false,
    recheckSession: h.recheck,
    ...auth,
  };
  return render(
    <AccountLayout>
      <p>account content</p>
    </AccountLayout>
  );
};

beforeEach(() => {
  h.replace.mockReset();
  h.recheck.mockReset();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it('says after 6 seconds that the account is still loading', () => {
  vi.useFakeTimers();
  show({ isLoading: true });
  act(() => void vi.advanceTimersByTime(5_900));
  expect(screen.queryByRole('status')).toBeNull();
  act(() => void vi.advanceTimersByTime(200));
  expect(screen.getByRole('status').textContent).toContain('still loading');
});

it.each([
  ['RENEWAL_UNANSWERED', 'Check your connection'],
  ['NETWORK_ERROR', 'Check your connection'],
  ['INTERNAL_ERROR', 'This did not load. Try again.'],
])('%s: stays, says so and offers Try again', (sessionFailure, words) => {
  show({ sessionFailure });
  expect(h.replace).not.toHaveBeenCalled();
  expect(screen.getByRole('alert').textContent).toContain(words);
  expect(screen.queryByText('account content')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(h.recheck).toHaveBeenCalledTimes(1);
});

it('a "no" from the server still leads to sign-in', () => {
  show({});
  expect(h.replace).toHaveBeenCalledWith('/auth/login?redirect=%2Faccount');
});
