// @vitest-environment jsdom
/**
 * Round 6 (store#1498 review): the buyer's card prices live as long as the tab, so EVERY identity change must empty them, not only
 * a mounted card noticing a sign-out. A sign-out on a page with no product card on screen is the case that leaked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';

const mocks = vi.hoisted(() => ({ getProfile: vi.fn(), logout: vi.fn(), login: vi.fn() }));
vi.mock('../lib/api', async importOriginal => ({
  ...(await importOriginal<object>()),
  api: { getProfile: mocks.getProfile, logout: mocks.logout, login: mocks.login },
  getProfileWithMountRetries: mocks.getProfile,
}));
const storeId = vi.hoisted(() => ({ id: 'store-1' }));
vi.mock('./StoreContext', () => ({ useStore: () => ({ store: { id: storeId.id } }) }));
vi.mock('next/navigation', () => ({ usePathname: () => '/ar/account' }));

function storage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
  };
}
vi.stubGlobal('localStorage', storage());
vi.stubGlobal('sessionStorage', storage());

import { onIdentityChange } from '../lib/identity-change';
import { AuthProvider, useAuth } from './AuthContext';

const emptied = vi.fn();
onIdentityChange(emptied);

let auth: ReturnType<typeof useAuth>;
function Probe() {
  auth = useAuth();
  return null;
}
const mount = async () => {
  const r = render(
    <AuthProvider>
      <Probe />
    </AuthProvider>
  );
  await act(async () => {});
  return r;
};

beforeEach(() => {
  emptied.mockClear();
  localStorage.setItem('hadSession', '1');
  mocks.getProfile.mockResolvedValue({
    success: true,
    data: { user: { id: 'buyer-A', role: 'customer' } },
  });
  mocks.logout.mockReset().mockResolvedValue(undefined);
  mocks.login.mockReset();
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
});

describe('identity change empties the per-shopper caches', () => {
  it('sign-out with no product card mounted', async () => {
    await mount();
    emptied.mockClear(); // the A session is known
    await act(async () => auth.logout());
    expect(emptied).toHaveBeenCalledTimes(1);
  });

  it('a different buyer signing in on the same tab (A out, B in)', async () => {
    await mount();
    await act(async () => auth.logout());
    emptied.mockClear();
    mocks.login.mockResolvedValue({
      success: true,
      data: { user: { id: 'buyer-B', role: 'customer' } },
    });
    await act(async () => void (await auth.login('b@example.test', 'pw')));
    expect(auth.user?.id).toBe('buyer-B');
    expect(emptied).toHaveBeenCalledTimes(1);
  });

  it('a re-render with the same buyer does not empty it', async () => {
    const r = await mount();
    emptied.mockClear();
    r.rerender(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    );
    await act(async () => {});
    expect(emptied).not.toHaveBeenCalled();
  });
});
