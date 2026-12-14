// @vitest-environment jsdom
/** Sign-out is a button + router.push, not an <a>: a dirty form on screen must ask first and keep the session if the user stays. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';

const push = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push }),
  usePathname: () => '/login',
}));
vi.mock('next-intl', () => ({
  useTranslations: () => Object.assign((key: string) => key, { has: () => true }),
}));
vi.mock('@ebda/shared', () => ({
  isIosWebkit: () => false,
  safeInternalPath: (raw: string | null, fallback: string) => raw ?? fallback,
  sessionHintCookieClears: () => [],
}));
const requestConfirm = vi.fn();
vi.mock('@/hooks/useConfirm', () => ({ requestConfirm: (o: unknown) => requestConfirm(o) }));

import { AuthProvider, useAuth } from '../auth';
import { registerUnsavedGuard } from '@/hooks/unsaved-navigation';

function mockLocalStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  push.mockReset();
  requestConfirm.mockReset();
});

async function setup(answer: boolean, opts?: { force?: boolean }) {
  vi.stubGlobal('localStorage', mockLocalStorage());
  localStorage.setItem('accessToken', 'a');
  const fetchMock = vi
    .fn()
    .mockResolvedValue({ ok: true, status: 200, json: async () => ({ success: true }) });
  vi.stubGlobal('fetch', fetchMock);
  requestConfirm.mockResolvedValue(answer);
  const unregister = registerUnsavedGuard(() => ({
    object: 'o',
    consequence: 'c',
    confirmLabel: 'l',
  }));
  const { result } = renderHook(() => useAuth(), {
    wrapper: ({ children }) => <AuthProvider>{children}</AuthProvider>,
  });
  await act(async () => {
    await result.current.logout(opts);
  });
  unregister();
  return fetchMock;
}

describe('logout with a dirty form', () => {
  it('stays signed in and calls nothing when the user declines', async () => {
    const fetchMock = await setup(false);
    expect(requestConfirm).toHaveBeenCalledTimes(1);
    // (the mount-time session check may fetch; the logout request must not)
    expect(fetchMock.mock.calls.filter(c => String(c[0]).includes('logout'))).toEqual([]);
    expect(localStorage.getItem('accessToken')).toBe('a');
    expect(push).not.toHaveBeenCalled();
  });

  it('signs out after the user confirms', async () => {
    await setup(true);
    expect(localStorage.getItem('accessToken')).toBeNull();
    expect(push).toHaveBeenCalledWith('/login');
  });

  it('a forced sign-out asks nothing and completes, even where the answer would be "stay"', async () => {
    const fetchMock = await setup(false, { force: true });
    expect(requestConfirm).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls.some(c => String(c[0]).includes('logout'))).toBe(true);
    expect(localStorage.getItem('accessToken')).toBeNull();
    expect(push).toHaveBeenCalledWith('/login');
  });
});
