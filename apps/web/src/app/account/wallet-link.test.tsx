// @vitest-environment jsdom
/** The account menu keeps "Wallet" when the wallet read failed: only a clear "no wallet" removes it. */
import { afterEach, expect, it, vi } from 'vitest';
import type { AnchorHTMLAttributes, ReactNode } from 'react';
import { cleanup, render, screen } from '@testing-library/react';

const h = vi.hoisted(() => ({
  summary: { wallet: null, errorCode: null } as { wallet: unknown; errorCode: string | null },
}));
vi.mock('next/navigation', async () => (await import('./test-navigation')).navigationMock());
vi.mock('../../contexts/LanguageContext', () => ({
  useLanguage: () => ({ language: 'en', t: (en: string) => en }),
}));
vi.mock('../../contexts/StoreContext', () => ({ useStoreUrl: () => (p: string) => p }));
vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'u1' }, isAuthenticated: true, isLoading: false }),
}));
vi.mock('../../contexts/FeatureContext', () => ({
  useFeatures: () => ({ isEnabled: () => false }),
}));
vi.mock('../../hooks/useWallet', () => ({ useWallet: () => h.summary }));
vi.mock('../../hooks/useLoyaltyLink', () => ({ useLoyaltyLink: () => null }));
vi.mock('../../components', () => ({
  ShopChrome: (p: { children: ReactNode }) => <div>{p.children}</div>,
}));
vi.mock('../../components/StoreLink', () => ({
  default: (p: AnchorHTMLAttributes<HTMLAnchorElement>) => <a {...p} />,
}));

import AccountLayout from './layout';

afterEach(cleanup);

it.each([
  ['the read failed', null, 'NETWORK_ERROR', true],
  ['the store has no wallet', null, null, false],
  ['the wallet was read', { balance: 0, checkoutAvailable: true }, null, true],
])('%s', (_case, wallet, errorCode, shown) => {
  h.summary = { wallet, errorCode };
  render(
    <AccountLayout>
      <p>page</p>
    </AccountLayout>
  );
  expect(screen.queryByText('Wallet') !== null).toBe(shown);
});
