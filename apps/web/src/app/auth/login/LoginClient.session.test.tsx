// @vitest-environment jsdom
/**
 * SHOPPER-SIGNOUT-1 (P1): "I signed in as a shopper and it logged me out again".
 *
 * The password form called `api.login` directly, so the session cookies were set but the AuthProvider
 * (the ONLY auth checker) never learned about it. Its one mount check had already run on /auth/login
 * (`auth` is a session-intent route) and answered "guest"; it never re-runs. The client navigation to
 * `?redirect=/account` then reached the account guard with `isAuthenticated === false`, and the guard sent
 * the shopper straight back to the sign-in page. Reproduced on the live storefront (ameliaaurum.com) with
 * the login answer stubbed in the page: login 200 -> /account -> back on /auth/login?redirect=%2Faccount,
 * with no /auth/me call in between.
 *
 * This mounts the REAL AuthProvider and the REAL LoginClient (only the network is stubbed) and asserts what
 * the account guard (app/account/layout.tsx) reads right after a successful sign-in.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({
  login: vi.fn(),
  getProfile: vi.fn(),
  getProfileWithMountRetries: vi.fn(),
  push: vi.fn(),
  syncCartToBackend: vi.fn(async () => {}),
}));

vi.mock('@/lib/api', async importOriginal => {
  const real = await importOriginal<typeof import('@/lib/api')>();
  return {
    ...real,
    api: { ...real.api, login: h.login, getProfile: h.getProfile },
    getProfileWithMountRetries: h.getProfileWithMountRetries,
  };
});
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: h.push, replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams('redirect=/account'),
  usePathname: () => '/auth/login',
}));
vi.mock('next/link', () => ({ default: ({ children }: { children: unknown }) => children }));
vi.mock('../../../components', () => ({
  MinimalChrome: ({ children }: { children: unknown }) => children,
}));
vi.mock('../../../components/ResendVerification', () => ({ default: () => null }));
vi.mock('../../../contexts/CartContext', () => ({
  useCart: () => ({ syncCartToBackend: h.syncCartToBackend }),
}));
vi.mock('../../../contexts/StoreContext', () => ({
  useStoreUrl: () => (p: string) => p,
  useStore: () => ({ store: { id: 'store-1' } }),
}));
vi.mock('../../../contexts/LanguageContext', () => ({
  useLanguage: () => ({ t: (en: string) => en }),
}));
vi.mock('../../../lib/passkeys', () => ({
  passkeysSupported: () => false,
  passkeyAutofillSupported: async () => false,
  isPasskeyCancel: () => true,
  runPasskeyAuthentication: vi.fn(),
}));

// The shared jsdom setup has no Web Storage: Map-backed ones, so the session hint is real state.
const local = new Map<string, string>();
const tab = new Map<string, string>();
const storage = (m: Map<string, string>) => ({
  getItem: (k: string) => m.get(k) ?? null,
  setItem: (k: string, v: string) => void m.set(k, v),
  removeItem: (k: string) => void m.delete(k),
  clear: () => m.clear(),
});
vi.stubGlobal('localStorage', storage(local));
vi.stubGlobal('sessionStorage', storage(tab));

import { AuthProvider, useAuth } from '../../../contexts/AuthContext';
import LoginClient from './LoginClient';

const GUEST = { success: true, data: { user: null } };
const SHOPPER = { id: 'u1', email: 'shopper@example.test', role: 'customer' };

let auth: ReturnType<typeof useAuth> | null = null;
function AccountGuardProbe() {
  auth = useAuth();
  return null;
}

beforeEach(() => {
  auth = null;
  local.clear();
  tab.clear();
  // A returning shopper's browser (the state seen in the QA Chrome): the hint is there, the cookies are not.
  local.set('hadSession', '1');
  h.login.mockReset();
  h.push.mockReset();
  h.getProfile.mockReset().mockResolvedValue(GUEST);
  h.getProfileWithMountRetries.mockReset().mockResolvedValue(GUEST);
});
afterEach(() => cleanup());

describe('shopper password sign-in reaches the AuthProvider (SHOPPER-SIGNOUT-1)', () => {
  it('after a successful sign-in the account guard sees a signed-in shopper, not a guest', async () => {
    h.login.mockResolvedValue({
      success: true,
      data: { user: SHOPPER, accessToken: 'a', refreshToken: 'r', csrfToken: 'c' },
    });
    const { container } = render(
      <AuthProvider>
        <LoginClient />
        <AccountGuardProbe />
      </AuthProvider>
    );
    // The mount check on /auth/login answered "guest" and settled.
    await waitFor(() => expect(auth!.isLoading).toBe(false));
    expect(auth!.isAuthenticated).toBe(false);

    fireEvent.change(container.querySelector('input[type="email"]') as HTMLInputElement, {
      target: { value: 'shopper@example.test' },
    });
    fireEvent.change(container.querySelector('input[type="password"]') as HTMLInputElement, {
      target: { value: 'Correct-Pass-1' },
    });
    await act(async () => {
      fireEvent.submit(container.querySelector('form') as HTMLFormElement);
    });

    await waitFor(() => expect(h.push).toHaveBeenCalledWith('/account'));
    // What app/account/layout.tsx reads before deciding to bounce back to /auth/login.
    expect(auth!.isLoading).toBe(false);
    expect(auth!.isAuthenticated).toBe(true);
    expect(auth!.user?.id).toBe('u1');
    expect(h.login).toHaveBeenCalledWith('shopper@example.test', 'Correct-Pass-1', 'store-1');
  });

  it('a refused sign-in leaves the shopper a guest and keeps the API refusal code', async () => {
    h.login.mockResolvedValue({
      success: false,
      error: { code: 'EMAIL_NOT_VERIFIED', message: 'x' },
    });
    const { container, findByRole } = render(
      <AuthProvider>
        <LoginClient />
        <AccountGuardProbe />
      </AuthProvider>
    );
    await waitFor(() => expect(auth!.isLoading).toBe(false));
    await act(async () => {
      fireEvent.submit(container.querySelector('form') as HTMLFormElement);
    });
    expect((await findByRole('alert')).textContent).toContain('not verified');
    expect(auth!.isAuthenticated).toBe(false);
    expect(h.push).not.toHaveBeenCalled();
  });
});
