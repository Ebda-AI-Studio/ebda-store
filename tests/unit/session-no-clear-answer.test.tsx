// @vitest-environment jsdom
/**
 * Admin and orders: what a person sees when a session check gets no clear answer. The real AuthProvider, api client and
 * AuthGate of each app run against a fake network; only the router and the translations are stand-ins.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState, type ComponentType, type ReactNode } from 'react';

const nav = vi.hoisted(() => ({ path: '/', push: vi.fn(), replace: vi.fn() }));
vi.mock('next/navigation', () => {
  const router = { push: nav.push, replace: nav.replace };
  return { useRouter: () => router, usePathname: () => nav.path };
});
vi.mock('next-intl', () => ({
  useTranslations: () => Object.assign((key: string) => key, { has: () => true }),
}));

type Answer = { status: number; body?: unknown } | 'offline' | 'silent';
const USER = { id: 'u1', role: 'store_admin', email: 'a@example.test' };
const signedIn: Answer = { status: 200, body: { success: true, data: { user: USER } } };
const refusal = (status: number, code: string): Answer => ({
  status,
  body: { success: false, error: { code } },
});
const granted: Answer = {
  status: 200,
  body: { success: true, data: { access_token: 'tok', expires_at: 1 } },
};

/** What each end answers now; a test changes it while the page is open. */
let net: { me: Answer; token: Answer; exchange: Answer; logout: Answer };
let calls: string[];

function fakeFetch(input: unknown, init?: RequestInit) {
  const url = String(input);
  const end = url.includes('/token')
    ? 'token'
    : url.includes('/auth/session')
      ? 'exchange'
      : url.includes('/logout')
        ? 'logout'
        : 'me';
  calls.push(end);
  const answer = net[end];
  if (answer === 'offline') return Promise.reject(new TypeError('Failed to fetch'));
  if (answer === 'silent') {
    return new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('x', 'AbortError')));
    });
  }
  return Promise.resolve({
    status: answer.status,
    ok: answer.status < 400,
    json: async () => {
      if (answer.body === undefined) throw new SyntaxError('not JSON');
      return answer.body;
    },
  });
}
const everything = (answer: Answer) => {
  net = { me: answer, token: answer, exchange: answer, logout: answer };
};

function storage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, String(v)),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
  };
}

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  nav.push.mockClear();
  nav.path = '/orders';
  calls = [];
  everything(signedIn);
  vi.stubGlobal('localStorage', storage());
  vi.stubGlobal('sessionStorage', storage());
  vi.stubGlobal('fetch', vi.fn(fakeFetch));
  localStorage.setItem('hadSession', '1');
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
/**
 * The pauses of the watch are spread at random (50-150 %, the longest about 90 s), so a test that needs "the next check" waits
 * for the state it needs, with a limit, instead of a fixed time that a long draw can overshoot.
 */
const passUntil = async (done: () => boolean, limitMs = 120_000) => {
  for (let waited = 0; waited < limitMs && !done(); waited += 500) await pass(500);
};
const toLogin = () =>
  nav.push.mock.calls.map(c => String(c[0])).filter(u => u.startsWith('/login'));

function Page({ useAuth }: { useAuth: () => { logout: () => Promise<void> } }) {
  const [text, setText] = useState('');
  const { logout } = useAuth();
  return (
    <div data-testid="protected">
      <input aria-label="name" value={text} onChange={e => setText(e.target.value)} />
      <button onClick={() => void logout()}>sign out</button>
    </div>
  );
}

const apps = {
  admin: async () => {
    const auth = await import('@admin/lib/auth');
    const { AuthGate } = await import('@admin/components/AuthGate');
    const Language = ({ children }: { children: ReactNode }) => <>{children}</>;
    return { auth, AuthGate, Language };
  },
  orders: async () => {
    const auth = await import('@orders/lib/auth');
    const { AuthGate } = await import('@orders/components/AuthGate');
    const { LanguageProvider } = await import('@orders/contexts/LanguageContext');
    return { auth, AuthGate, Language: LanguageProvider };
  },
};

describe.each(['admin', 'orders'] as const)('%s: no clear answer about the session', app => {
  async function open() {
    const { auth, AuthGate, Language } = await apps[app]();
    const Provider = auth.AuthProvider as ComponentType<{ children: ReactNode }>;
    const tree = () => (
      <Language>
        <Provider>
          <AuthGate>
            <Page useAuth={auth.useAuth} />
          </AuthGate>
        </Provider>
      </Language>
    );
    const view = render(tree());
    await pass(0);
    return { rerender: () => view.rerender(tree()) };
  }
  const isOpen = () => screen.queryByTestId('protected') !== null;

  it('503, then 200: the page opens, /login is never shown', async () => {
    net.me = { status: 503 };
    await open();
    expect(isOpen()).toBe(false);
    net.me = signedIn;
    await pass(3_000);
    expect(isOpen()).toBe(true);
    expect(toLogin()).toEqual([]);
  });

  it('offline for a minute at page load: nothing protected, the line, then it opens by itself', async () => {
    everything('offline');
    await open();
    await pass(60_000);
    expect(isOpen()).toBe(false);
    expect(screen.queryByTestId('connection-page')).not.toBeNull();
    expect(toLogin()).toEqual([]);
    everything(signedIn);
    await act(async () => void window.dispatchEvent(new Event('online')));
    await pass(3_000);
    expect(isOpen()).toBe(true);
    expect(screen.queryByTestId('connection-page')).toBeNull();
  });

  it.each([403, 404, 418])(
    'a %i that is not from our API says nothing about the session',
    async status => {
      net.me = { status };
      await open();
      await pass(20_000);
      net.me = refusal(401, 'TOKEN_INVALID');
      net.token = { status };
      await passUntil(() => calls.includes('token'));
      expect(calls).toContain('token');
      await pass(5_000);
      expect(toLogin()).toEqual([]);
      expect(localStorage.getItem('hadSession')).toBe('1');
    }
  );

  it('after two minutes the waiting page also offers to sign in again', async () => {
    everything('offline');
    await open();
    await pass(115_000);
    expect(screen.getAllByRole('button')).toHaveLength(1);
    await pass(10_000);
    expect(toLogin()).toEqual([]);
    fireEvent.click(screen.getAllByRole('button')[1]!);
    expect(toLogin()).toEqual(['/login']);
  });

  it('a server that never answers is unknown too, and the button asks again', async () => {
    net.me = 'silent';
    await open();
    await pass(8_000);
    expect(screen.queryByTestId('connection-page')).not.toBeNull();
    await pass(8_000); // the first check reaches its limit
    while (calls.length < 2) await pass(500); // the next one starts after a short pause
    await pass(15_000); // and reaches its limit
    expect(toLogin()).toEqual([]);
    net.me = signedIn;
    const before = calls.length;
    fireEvent.click(screen.getByRole('button'));
    await pass(1_600);
    expect(calls.length).toBe(before + 1);
    expect(isOpen()).toBe(true);
  });

  it('a 200 that names no user never opens the page', async () => {
    net.me = { status: 200 };
    await open();
    await pass(60_000);
    expect(isOpen()).toBe(false);
    expect(toLogin()).toEqual([]);
  });

  it.each([
    [
      'no session',
      () => ((net.me = refusal(401, 'TOKEN_INVALID')), (net.token = refusal(401, 'NO_SESSION'))),
    ],
    ['account suspended', () => (net.me = refusal(403, 'ACCOUNT_SUSPENDED'))],
    ['account gone', () => (net.me = refusal(404, 'NOT_FOUND'))],
    [
      'revoked at the exchange',
      () => (
        (net.me = refusal(401, 'TOKEN_INVALID')),
        (net.token = granted),
        (net.exchange = refusal(401, 'TOKEN_REVOKED'))
      ),
    ],
    [
      'must sign in again',
      () => (
        (net.me = refusal(401, 'REAUTH_REQUIRED')),
        (net.token = granted),
        (net.exchange = refusal(401, 'REAUTH_REQUIRED'))
      ),
    ],
  ])('a clear refusal goes to /login at once: %s', async (_name, set) => {
    set();
    await open();
    expect(isOpen()).toBe(false);
    expect(toLogin().length).toBeGreaterThan(0);
  });

  it('a renewal that gets no answer keeps the session of this browser', async () => {
    net.me = refusal(401, 'TOKEN_INVALID');
    net.token = 'offline';
    await open();
    await pass(60_000);
    expect(localStorage.getItem('hadSession')).toBe('1');
    expect(toLogin()).toEqual([]);
  });

  it('an open page keeps its typed text through an outage, under the line', async () => {
    await open();
    const input = screen.getByLabelText('name') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'linen shirt' } });
    everything('offline');
    await act(async () => void window.dispatchEvent(new Event('offline')));
    await pass(60_000);
    expect(screen.queryByTestId('connection-bar')).not.toBeNull();
    everything(signedIn);
    await act(async () => void window.dispatchEvent(new Event('online')));
    await pass(3_000);
    expect(screen.queryByTestId('connection-bar')).toBeNull();
    expect(screen.getByLabelText('name')).toBe(input);
    expect(input.value).toBe('linen shirt');
    expect(toLogin()).toEqual([]);
  });

  it('revoked while offline: the first clear answer closes the page', async () => {
    await open();
    everything('offline');
    await act(async () => void window.dispatchEvent(new Event('offline')));
    await pass(20_000);
    expect(isOpen()).toBe(true);
    net.me = refusal(401, 'TOKEN_REVOKED');
    net.token = refusal(401, 'NO_SESSION');
    await act(async () => void window.dispatchEvent(new Event('online')));
    await pass(3_000);
    expect(isOpen()).toBe(false);
    expect(toLogin().length).toBeGreaterThan(0);
  });

  it('another account in the same browser closes the page instead of changing who acts', async () => {
    await open();
    everything('offline');
    await act(async () => void window.dispatchEvent(new Event('offline')));
    await pass(5_000);
    net.me = { status: 200, body: { data: { user: { ...USER, id: 'u2' } } } };
    await act(async () => void window.dispatchEvent(new Event('online')));
    await pass(3_000);
    expect(isOpen()).toBe(false);
    expect(toLogin().length).toBeGreaterThan(0);
  });

  it('signed out while offline: a new page load stays closed and goes to /login', async () => {
    await open();
    everything('offline');
    fireEvent.click(screen.getByText('sign out'));
    await pass(1_000);
    expect(isOpen()).toBe(false);
    cleanup();
    vi.resetModules();
    nav.push.mockClear();
    // The cookie the sign-out could not reach would still be accepted.
    net.me = signedIn;
    await open();
    await pass(60_000);
    expect(isOpen()).toBe(false);
    expect(toLogin().length).toBeGreaterThan(0);
  });

  it('on /login after an unknown answer: asks on, keeps the typed text, and reports the session when it is back', async () => {
    nav.path = '/login';
    everything('offline');
    const { auth } = await apps[app]();
    const seen: boolean[] = [];
    const { AuthGate, Language } = await apps[app]();
    const Login = () => {
      const { isAuthenticated, isLoading } = auth.useAuth();
      const [text, setText] = useState('');
      seen.push(!isLoading && isAuthenticated);
      return <input aria-label="email" value={text} onChange={e => setText(e.target.value)} />;
    };
    const Provider = auth.AuthProvider as ComponentType<{ children: ReactNode }>;
    render(
      <Language>
        <Provider>
          <AuthGate>
            <Login />
          </AuthGate>
        </Provider>
      </Language>
    );
    await pass(10_000);
    const input = screen.getByLabelText('email') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'owner@' } });
    await pass(30_000);
    expect(seen.at(-1)).toBe(false);
    expect(screen.getByLabelText('email')).toBe(input);
    expect(input.value).toBe('owner@');
    everything(signedIn);
    await act(async () => void window.dispatchEvent(new Event('online')));
    await pass(3_000);
    expect(seen.at(-1)).toBe(true);
  });

  it('on /login a visitor who never had a session is not asked about again', async () => {
    nav.path = '/login';
    localStorage.clear();
    everything('offline');
    await open();
    await pass(600_000);
    expect(calls).toEqual(['me']);
  });

  it('changed rights of the same person arrive with the next check', async () => {
    const { auth, Language } = await apps[app]();
    const Provider = auth.AuthProvider as ComponentType<{ children: ReactNode }>;
    const Rights = () => {
      const { user } = auth.useAuth() as { user: { permissions?: string[] } | null };
      return <p data-testid="rights">{user?.permissions?.join() ?? ''}</p>;
    };
    const withRights = (permissions: string[]): Answer => ({
      status: 200,
      body: { data: { user: { ...USER, permissions } } },
    });
    net.me = withRights(['orders', 'refunds']);
    render(
      <Language>
        <Provider>
          <Rights />
        </Provider>
      </Language>
    );
    await pass(0);
    expect(screen.getByTestId('rights').textContent).toBe('orders,refunds');
    net.me = withRights(['orders']);
    await act(async () => void window.dispatchEvent(new Event('offline')));
    await pass(100);
    expect(screen.getByTestId('rights').textContent).toBe('orders');
  });

  it('a renewal without an answer stays the only one: later attempts join it', async () => {
    net.me = refusal(401, 'TOKEN_INVALID');
    net.token = 'silent';
    await open();
    for (let i = 0; i < 12; i += 1) await pass(10_000);
    expect(calls.filter(c => c === 'me').length).toBeGreaterThan(2);
    expect(calls.filter(c => c === 'token')).toHaveLength(1);
  });

  it('an outage of ten minutes costs each open page only a few requests', async () => {
    everything({ status: 503 });
    await open();
    await pass(600_000);
    expect(calls.length).toBeGreaterThan(8);
    expect(calls.length).toBeLessThan(30);
  });
});
