// @vitest-environment jsdom
/** A page load whose session check gets no answer about the session must not send a signed-in person to /login. */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { renderHook, act, cleanup } from '@testing-library/react';

const push = vi.fn();
const router = { push, replace: vi.fn() };
vi.mock('next/navigation', () => ({
  useRouter: () => router,
  usePathname: () => '/stores/s1/notifications',
}));
vi.mock('next-intl', () => ({
  useTranslations: () => Object.assign((key: string) => key, { has: () => true }),
}));

function storageMock() {
  const store = new Map<string, string>();
  return {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
  };
}
const json = (status: number, body: unknown) => ({
  status,
  ok: status < 400,
  json: async () => body,
});
const offline = () => Promise.reject(new TypeError('Failed to fetch'));
const me = () => json(200, { success: true, data: { user: { id: 'u1', role: 'store_admin' } } });
const expired = () => json(401, { success: false, error: { code: 'TOKEN_INVALID' } });

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  push.mockClear();
  vi.stubGlobal('localStorage', storageMock());
  vi.stubGlobal('sessionStorage', storageMock());
  localStorage.setItem('hadSession', '1');
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function load(fetchImpl: (url: string, n: number) => unknown) {
  let n = 0;
  const fetchMock = vi.fn((url: string) => Promise.resolve(fetchImpl(String(url), ++n)));
  vi.stubGlobal('fetch', fetchMock);
  const { AuthProvider, useAuth } = await import('../auth');
  const view = renderHook(() => useAuth(), {
    wrapper: ({ children }) => <AuthProvider>{children}</AuthProvider>,
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000);
  });
  return { view };
}

describe('a page load of a signed-in merchant', () => {
  it('control: a healthy session stays', async () => {
    const { view } = await load(() => me());
    expect(view.result.current.isAuthenticated).toBe(true);
    expect(push).not.toHaveBeenCalled();
  });

  it('control: a session the identity service says is gone goes to /login', async () => {
    await load(url =>
      url.includes('/token')
        ? json(401, { success: false, error: { code: 'NO_SESSION' } })
        : expired()
    );
    expect(push).toHaveBeenCalledWith(expect.stringMatching(/^\/login/));
  });

  it('one dropped connection on the first check does not show the sign-in form', async () => {
    const { view } = await load((_u, n) => (n === 1 ? offline() : me()));
    await act(async () => void (await vi.advanceTimersByTimeAsync(3_000)));
    expect(view.result.current.isAuthenticated).toBe(true);
    expect(push).not.toHaveBeenCalled();
  });

  it('one 503 on the first check does not show the sign-in form', async () => {
    const { view } = await load((_u, n) => (n === 1 ? json(503, {}) : me()));
    await act(async () => void (await vi.advanceTimersByTimeAsync(3_000)));
    expect(view.result.current.isAuthenticated).toBe(true);
    expect(push).not.toHaveBeenCalled();
  });

  it('a renewal that is offline for one minute does not show the sign-in form', async () => {
    await load(url => (url.includes('/token') ? offline() : expired()));
    expect(push.mock.calls).toEqual([]);
  });

  it('an unexplained refusal right after a confirmed session does not end it', async () => {
    await load(url =>
      url.includes('/token')
        ? json(200, { success: true, data: { access_token: 'tok', expires_at: 1 } })
        : expired()
    );
    expect({ pushed: push.mock.calls, had: localStorage.getItem('hadSession') }).toEqual({
      pushed: [],
      had: '1',
    });
  });
});
