// @vitest-environment jsdom
/** A sign-out that failed says so where the button is, offers another try, and leaves the shopper on the account page. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AnchorHTMLAttributes, ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

const h = vi.hoisted(() => ({ logout: vi.fn(), push: vi.fn() }));
vi.mock('next/navigation', () => ({
  usePathname: () => '/account',
  useRouter: () => ({ push: h.push, replace: () => {} }),
}));
vi.mock('../../contexts/LanguageContext', () => ({
  useLanguage: () => ({ language: 'en', t: (en: string) => en }),
  translations: {},
}));
vi.mock('../../contexts/StoreContext', () => ({ useStoreUrl: () => (p: string) => p }));
vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 'u1' },
    isAuthenticated: true,
    isLoading: false,
    logout: h.logout,
  }),
}));
vi.mock('../../contexts/FeatureContext', () => ({
  useFeatures: () => ({ isEnabled: () => false }),
}));
vi.mock('../../hooks/useWallet', () => ({ useWallet: () => ({ wallet: null }) }));
vi.mock('../../hooks/useLoyaltyLink', () => ({ useLoyaltyLink: () => null }));
vi.mock('../../components', () => ({
  ShopChrome: (p: { children: ReactNode }) => <div>{p.children}</div>,
}));
vi.mock('../../components/StoreLink', () => ({
  default: (p: AnchorHTMLAttributes<HTMLAnchorElement>) => <a {...p} />,
}));

import AccountLayout from './layout';

beforeEach(() => {
  h.logout.mockReset();
  h.push.mockReset();
});
afterEach(cleanup);

const tap = (name: string) =>
  act(async () => {
    fireEvent.click(screen.getByRole('button', { name }));
  });

it('says it failed, stays, and the retry signs out', async () => {
  h.logout.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  render(<AccountLayout>page</AccountLayout>);
  await tap('Log out');
  expect(screen.getByRole('alert').textContent).toContain('may still be signed in');
  expect(h.push).not.toHaveBeenCalled();
  await tap('Try Again');
  expect(h.logout).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(h.push).toHaveBeenCalledWith('/');
});

it('says nothing when the sign-out worked', async () => {
  h.logout.mockResolvedValue(true);
  render(<AccountLayout>page</AccountLayout>);
  await tap('Log out');
  expect(screen.queryByRole('alert')).toBeNull();
  expect(h.push).toHaveBeenCalledWith('/');
});
