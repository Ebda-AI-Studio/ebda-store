// @vitest-environment jsdom
/** Signing out removes this store's saved checkout details from the browser; a guest or an expired session keeps them. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';

const mocks = vi.hoisted(() => ({ getProfile: vi.fn(), logout: vi.fn() }));
vi.mock('../lib/api', async importOriginal => ({
  ...(await importOriginal<object>()),
  api: { getProfile: mocks.getProfile, logout: mocks.logout },
  getProfileWithMountRetries: mocks.getProfile,
}));
vi.mock('./StoreContext', () => ({ useStore: () => ({ store: { id: 'store-1' } }) }));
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

import { AuthProvider, useAuth } from './AuthContext';

let auth: ReturnType<typeof useAuth>;
function Probe() {
  auth = useAuth();
  return null;
}
const mount = async () => {
  render(
    <AuthProvider>
      <Probe />
    </AuthProvider>
  );
  await act(async () => {});
};
const saved = () => [
  localStorage.getItem('force:checkout:store-1'),
  sessionStorage.getItem('force-checkout-form-store-1'),
];

beforeEach(() => {
  localStorage.setItem('hadSession', '1');
  localStorage.setItem('force:checkout:store-1', '{"phone":"1"}');
  localStorage.setItem('force:checkout:store-2', '{"phone":"2"}');
  sessionStorage.setItem('force-checkout-form-store-1', '{"phone":"1"}');
  mocks.getProfile.mockResolvedValue({
    success: true,
    data: { user: { id: 'u1', role: 'customer' } },
  });
  mocks.logout.mockReset().mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
});

describe('saved checkout details', () => {
  it('are removed on sign-out, for this store only', async () => {
    await mount();
    await act(async () => auth.logout());
    expect(saved()).toEqual([null, null]);
    expect(localStorage.getItem('force:checkout:store-2')).not.toBeNull();
    expect(auth.user).toBeNull();
  });

  it('are removed even when the sign-out request fails', async () => {
    mocks.logout.mockRejectedValue(new Error('offline'));
    await mount();
    await act(async () => auth.logout().catch(() => undefined));
    expect(saved()).toEqual([null, null]);
  });

  it('stay for a guest and after an expired session', async () => {
    mocks.getProfile.mockResolvedValue({ success: false, error: { code: 'UNAUTHORIZED' } });
    await mount();
    expect(auth.user).toBeNull();
    expect(saved()).toEqual(['{"phone":"1"}', '{"phone":"1"}']);
  });
});
