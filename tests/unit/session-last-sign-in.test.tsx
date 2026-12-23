// @vitest-environment jsdom
/**
 * Admin and orders: after a sign-in, both session cookies, the stored values and the page belong to the person who signed in.
 * The real AuthProvider and api client of each app run against fake servers with a cookie jar. Like a browser, the jar takes no
 * cookie from a request that was aborted. `tests/builder-e2e/last-sign-in.e2e.ts` shows the same in a real browser.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';

const nav = vi.hoisted(() => ({ path: '/login', push: vi.fn(), replace: vi.fn() }));
vi.mock('next/navigation', () => {
  const router = { push: nav.push, replace: nav.replace };
  return { useRouter: () => router, usePathname: () => nav.path };
});
vi.mock('next-intl', () => ({
  useTranslations: () => Object.assign((key: string) => key, { has: () => true }),
}));
vi.mock('@simplewebauthn/browser', () => ({
  browserSupportsWebAuthn: () => true,
  browserSupportsWebAuthnAutofill: async () => true,
  startAuthentication: async () => ({ id: 'made-up' }),
  startRegistration: vi.fn(),
}));

const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/=+$/, '');
const tok = (sub: string) => `${b64({ alg: 'ES256' })}.${b64({ sub, iat: 1, exp: 901 })}.x`;
const subOf = (token: string) => JSON.parse(atob(token.split('.')[1]!)).sub as string;
let rights: string[];
const person = (id: string) => ({
  id,
  role: 'store_admin',
  email: `${id}@example.test`,
  permissions: rights,
});
const ok = (data: unknown) => ({ status: 200, body: { success: true, data } });
const refused = (code: string) => ({ status: 401, body: { success: false, error: { code } } });

/** The two cookies of the browser: who each of them belongs to. */
let jar: { identity: string | null; store: string | null };
let down: boolean;
/** Answers of these ends wait until they are let through. */
let held: Set<string>;
let waiting: { end: string; let: () => void }[];
let calls: string[];
/** Who the Store answered, request by request. */
let servedStores: (string | null)[];
let freshTokenRefused: boolean;

type Reply = { status: number; body: unknown; set?: () => void };

function serve(end: string, sent: typeof jar, init?: RequestInit): Reply {
  const grant = (id: string): Reply => ({
    ...ok({ access_token: tok(id), expires_at: 1 }),
    set: () => void (jar.identity = id),
  });
  switch (end) {
    case 'token':
      // The identity service may hand out the next cookie with any token.
      return sent.identity ? grant(sent.identity) : refused('NO_SESSION');
    case 'session': {
      if (freshTokenRefused) return refused('TOKEN_INVALID');
      const id = subOf(String((init?.headers as Record<string, string>).Authorization).slice(7));
      return { ...ok({ user: person(id) }), set: () => void (jar.store = id) };
    }
    case 'login':
      return String(init?.body).includes('two-factor')
        ? ok({ mfaRequired: true, challenge: 'ch' })
        : String(init?.body).includes('wrong')
          ? refused('INVALID_CREDENTIALS')
          : grant('B');
    case 'mfa':
    case 'verify':
      return grant('B');
    case 'options':
      return ok({ challenge: 'c' });
    case 'logout':
      return { ...ok({}), set: () => void (jar = { identity: null, store: null }) };
    case 'stores':
      servedStores.push(sent.store);
      return sent.store
        ? ok({ stores: [{ id: `s-${sent.store}`, name: sent.store }] })
        : refused('X');
    default:
      return sent.store ? ok({ user: person(sent.store) }) : refused('TOKEN_INVALID');
  }
}

async function network(input: unknown, init?: RequestInit) {
  const end = new URL(String(input)).pathname.split('/').pop()!;
  calls.push(end);
  const signal = init?.signal;
  const aborted = () => new DOMException('aborted', 'AbortError');
  if (signal?.aborted) throw aborted();
  if (down) throw new TypeError('Failed to fetch');
  const reply = serve(end, { ...jar }, init);
  if (held.has(end)) {
    await new Promise<void>((resolve, reject) => {
      waiting.push({ end, let: resolve });
      signal?.addEventListener('abort', () => reject(aborted()));
    });
  }
  reply.set?.();
  return new Response(JSON.stringify(reply.body), { status: reply.status });
}

/** A change of the storage is announced to the OTHER tabs only: on when a test has a second one. */
let otherTab: boolean;

/** One storage for all tabs. */
function sharedStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, String(v));
      if (otherTab)
        window.dispatchEvent(Object.assign(new Event('storage'), { key: k, newValue: v }));
    },
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
  };
}

/** Web Locks as the browser does them: in order, `ifAvailable`, `signal`, and `steal`. */
function fakeLocks() {
  type Entry = { start: () => void; lose: () => void };
  const names = new Map<string, { holder: Entry | null; queue: Entry[] }>();
  const at = (name: string) => {
    if (!names.has(name)) names.set(name, { holder: null, queue: [] });
    return names.get(name)!;
  };
  const next = (name: string) => {
    const state = at(name);
    if (!state.holder && state.queue.length) state.queue.shift()!.start();
  };
  type Options = { ifAvailable?: boolean; steal?: boolean; signal?: AbortSignal };
  return {
    request(name: string, options: Options, fn: (lock: object | null) => Promise<unknown>) {
      const state = at(name);
      if (options.ifAvailable && state.holder) return Promise.resolve(fn(null));
      return new Promise((resolve, reject) => {
        const entry: Entry = {
          start: () => {
            state.holder = entry;
            Promise.resolve(fn({}))
              .then(resolve, reject)
              .finally(() => {
                if (state.holder === entry) state.holder = null;
                next(name);
              });
          },
          lose: () => reject(new DOMException('stolen', 'AbortError')),
        };
        options.signal?.addEventListener('abort', () => {
          if (!state.queue.includes(entry)) return;
          state.queue.splice(state.queue.indexOf(entry), 1);
          reject(new DOMException('aborted', 'AbortError'));
        });
        if (options.steal) {
          state.holder?.lose();
          entry.start();
        } else {
          state.queue.push(entry);
          next(name);
        }
      });
    },
  };
}

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  jar = { identity: 'A', store: null };
  down = false;
  held = new Set();
  waiting = [];
  calls = [];
  servedStores = [];
  freshTokenRefused = false;
  rights = ['orders', 'refunds'];
  otherTab = false;
  nav.path = '/login';
  nav.push.mockClear();
  vi.stubGlobal('localStorage', sharedStorage());
  vi.stubGlobal('sessionStorage', sharedStorage());
  vi.stubGlobal('fetch', vi.fn(network));
  localStorage.setItem('hadSession', '1');
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const letThrough = () =>
  act(async () => {
    held.clear();
    for (const w of waiting.splice(0)) w.let();
    await vi.advanceTimersByTimeAsync(0);
  });
const useSharedLock = () =>
  Object.defineProperty(navigator, 'locks', { value: fakeLocks(), configurable: true });
afterEach(() => {
  Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true });
});

interface Auth {
  user: { id: string } | null;
  isLoading: boolean;
  connection: { visible: boolean; offerSignIn: boolean };
  login: (email: string, password: string) => Promise<void | { challengeToken: string }>;
  completeMfaLogin: (challenge: string, code: string) => Promise<void>;
  loginWithCode: (email: string, code: string) => Promise<unknown>;
  loginWithPasskey: (mode: 'modal') => Promise<void>;
  logout: () => Promise<void>;
}

const ways: Record<string, (auth: () => Auth) => Promise<unknown>> = {
  password: auth => auth().login('b@example.test', 'made-up'),
  'two-factor': async auth => {
    const step = await auth().login('b@example.test', 'two-factor');
    await auth().completeMfaLogin(step!.challengeToken, '123456');
  },
  'mailed code': auth => auth().loginWithCode('b@example.test', '123456'),
  passkey: auth => auth().loginWithPasskey('modal'),
};
const cases = [
  ...Object.keys(ways).map(way => ['admin', way] as const),
  ...['password', 'two-factor'].map(way => ['orders', way] as const),
];

/** A tab: its own copy of the app's modules, the same cookies, storage and locks. */
async function tab(app: 'admin' | 'orders') {
  vi.resetModules();
  const auth = app === 'admin' ? await import('@admin/lib/auth') : await import('@orders/lib/auth');
  const api = app === 'admin' ? await import('@admin/lib/api') : await import('@orders/lib/api');
  const Provider = auth.AuthProvider as (p: { children: ReactNode }) => JSX.Element;
  const view = renderHook(() => auth.useAuth() as unknown as Auth, {
    wrapper: ({ children }: { children: ReactNode }) => <Provider>{children}</Provider>,
  });
  await pass(0);
  return { auth: () => view.result.current, api, view };
}

/** Start a sign-in and give it time; the result says how it ended. */
async function start(signIn: () => Promise<unknown>) {
  const result: { end?: 'done' | Error } = {};
  await act(async () => {
    signIn().then(
      () => (result.end = 'done'),
      e => (result.end = e as Error)
    );
    await vi.advanceTimersByTimeAsync(0);
  });
  return result;
}

describe.each([
  ['one shared turn', true],
  ['a browser without the shared lock', false],
])('%s', (_name, shared) => {
  beforeEach(() => {
    if (shared) useSharedLock();
  });

  describe.each(cases)('%s, %s', (app, way) => {
    it.each(['session', 'token'])(
      'a slow %s answer of the page load is over before the sign-in',
      async end => {
        held.add(end);
        const { auth } = await tab(app);
        expect(waiting.map(w => w.end)).toEqual([end]);
        const signIn = await start(() => ways[way]!(auth));
        expect(auth().user).toBeNull();
        held.clear();
        await pass(10_000);
        expect(signIn.end).toBe('done');
        await letThrough();
        await pass(1_000);
        expect({ shown: auth().user?.id, ...jar }).toEqual({
          shown: 'B',
          identity: 'B',
          store: 'B',
        });
        expect(localStorage.getItem('ebda.account')).toMatch(/^B /);
      }
    );

    it('after an outage on the sign-in page the retries renew nothing', async () => {
      down = true;
      const { auth } = await tab(app);
      await pass(40_000);
      down = false;
      held.add('session');
      calls = [];
      await pass(90_000);
      expect(calls.length).toBeGreaterThan(0);
      expect(calls.filter(c => c !== 'me')).toEqual([]);
      held.clear();
      await start(() => ways[way]!(auth));
      await letThrough();
      await pass(1_000);
      expect({ shown: auth().user?.id, ...jar }).toEqual({
        shown: 'B',
        identity: 'B',
        store: 'B',
      });
    });
  });

  it.each(['admin', 'orders'] as const)(
    '%s: an answer that comes in time is not thrown away, and the sign-in follows it',
    async app => {
      held.add('session');
      const { auth } = await tab(app);
      await start(() => auth().login('b@example.test', 'made-up'));
      await pass(1_000);
      expect(calls).not.toContain('login');
      await letThrough();
      await pass(100);
      expect(calls.indexOf('login')).toBeGreaterThan(calls.indexOf('session'));
      expect({ shown: auth().user?.id, ...jar }).toEqual({
        shown: 'B',
        identity: 'B',
        store: 'B',
      });
    }
  );

  it.each(['admin', 'orders'] as const)(
    '%s: a sign-in on a dead connection ends by itself and the second try works',
    async app => {
      jar.identity = null;
      const { auth } = await tab(app);
      held.add('login');
      const first = await start(() => auth().login('b@example.test', 'made-up'));
      await pass(31_000);
      expect(first.end).toBeInstanceOf(Error);
      held.clear();
      const second = await start(() => auth().login('b@example.test', 'made-up'));
      await pass(1_000);
      expect(second.end).toBe('done');
      expect(auth().user?.id).toBe('B');
    }
  );

  it.each(['admin', 'orders'] as const)(
    '%s: a refused password leaves the earlier session as it was',
    async app => {
      const { auth } = await tab(app);
      expect(auth().user?.id).toBe('A');
      const result = await start(() => auth().login('b@example.test', 'wrong'));
      expect(result.end).toBeInstanceOf(Error);
      expect({ shown: auth().user?.id, ...jar }).toEqual({
        shown: 'A',
        identity: 'A',
        store: 'A',
      });
    }
  );
});

describe.each(['admin', 'orders'] as const)('%s: pages and accounts', app => {
  it('two tabs: the sign-in waits for the other tab, and the other page closes and sends nothing', async () => {
    useSharedLock();
    nav.path = '/orders';
    jar.store = 'A';
    const first = await tab(app);
    expect(first.auth().user?.id).toBe('A');
    const second = await tab(app);
    otherTab = true;
    jar.store = null; // the short Store session ran out
    held.add('session');
    let retried: { data: unknown } | undefined;
    await act(async () => {
      void first.api.apiGet('/api/v1/admin/stores').then(r => (retried = r));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(waiting.map(w => w.end)).toEqual(['session']);
    await start(() => second.auth().login('b@example.test', 'made-up'));
    expect(calls).not.toContain('login');
    held.clear();
    await pass(10_000);
    await letThrough();
    expect({ shown: second.auth().user?.id, ...jar }).toEqual({
      shown: 'B',
      identity: 'B',
      store: 'B',
    });
    expect(first.auth().user).toBeNull();
    expect(nav.push.mock.calls.map(c => c[0])).toContain('/login?ended=again');
    expect(retried?.data).toBeNull();
    expect(servedStores).toEqual([null]);
  });

  it('a page that was still loading during a sign-in in another tab asks again', async () => {
    nav.path = '/orders';
    jar.store = 'A';
    held.add('me');
    const first = await tab(app);
    const second = await tab(app);
    otherTab = true;
    await start(() => second.auth().login('b@example.test', 'made-up'));
    expect(second.auth().user?.id).toBe('B');
    await letThrough();
    expect(first.auth().user).toBeNull();
    await pass(5_000);
    expect({ first: first.auth().user?.id, second: second.auth().user?.id }).toEqual({
      first: 'B',
      second: 'B',
    });
  });

  it('a request of a page whose account is not the signed-in one is not sent', async () => {
    nav.path = '/orders';
    jar.store = 'A';
    const { auth, api } = await tab(app);
    localStorage.setItem('ebda.account', 'B 1');
    jar = { identity: 'B', store: 'B' };
    calls = [];
    await act(async () => void (await api.apiGet('/api/v1/admin/stores')));
    expect(calls).toEqual([]);
    expect(auth().user).toBeNull();
  });

  it('an old page that the browser brings back closes when somebody else signed in meanwhile', async () => {
    nav.path = '/orders';
    jar.store = 'A';
    const { auth } = await tab(app);
    localStorage.setItem('ebda.account', 'B 1');
    expect(auth().user?.id).toBe('A');
    await act(async () => void window.dispatchEvent(new Event('pageshow')));
    expect(auth().user).toBeNull();
  });

  it('a renewal of an open page never takes over the session of another account', async () => {
    nav.path = '/orders';
    jar.store = 'A';
    const { auth, api } = await tab(app);
    jar = { identity: 'B', store: null };
    calls = [];
    await act(async () => void (await api.apiGet('/api/v1/admin/stores')));
    expect(calls).toEqual(['stores', 'token']);
    expect(jar.store).toBeNull();
    expect(auth().user).toBeNull();
    // What is stored in the browser is not this page's to remove.
    expect(localStorage.getItem('hadSession')).toBe('1');
  });

  it('a Store cookie that is not the one of the last sign-in is put right before anything is shown', async () => {
    nav.path = '/orders';
    localStorage.setItem('ebda.account', 'B 1');
    jar = { identity: 'B', store: 'A' };
    const { auth } = await tab(app);
    expect({ shown: auth().user?.id, ...jar }).toEqual({ shown: 'B', identity: 'B', store: 'B' });
  });

  it('a second person who comes back signed in to the same browser tab is let in, not sent to /login', async () => {
    nav.path = '/orders';
    jar = { identity: 'B', store: 'B' };
    const first = await tab(app);
    expect(first.auth().user?.id).toBe('B');
    await act(async () => {
      void first.auth().logout();
      await vi.advanceTimersByTimeAsync(1_000);
    });
    first.view.unmount();
    // The sign-in page uses up the one renewal without evidence that a tab has.
    nav.path = '/login';
    const signedOut = await tab(app);
    await pass(5_000);
    expect(signedOut.auth().user).toBeNull();
    expect(sessionStorage.getItem('authProbe')).toBe('1');
    expect(localStorage.getItem('hadSession')).toBeNull();
    signedOut.view.unmount();
    // A signed in on another Ebda page (the store's, with a passkey), which set both cookies.
    jar = { identity: 'A', store: 'A' };
    nav.path = '/orders';
    const back = await tab(app);
    await pass(5_000);
    expect({ shown: back.auth().user?.id, ...jar }).toEqual({
      shown: 'A',
      identity: 'A',
      store: 'A',
    });
    expect(localStorage.getItem('ebda.account')).toMatch(/^A /);
  });

  it('a Store cookie of another account is not enough when the identity service knows nobody', async () => {
    nav.path = '/orders';
    localStorage.removeItem('hadSession');
    sessionStorage.setItem('authProbe', '1');
    localStorage.setItem('ebda.account', 'B 1');
    jar = { identity: null, store: 'A' };
    const { auth } = await tab(app);
    await pass(5_000);
    expect(auth().user).toBeNull();
  });

  it('the next person does not inherit the stored choices', async () => {
    const keys =
      app === 'admin'
        ? ['selectedStoreId', 'ebda_focus_mode', 'csrfToken']
        : ['force-orders-selectedStoreId', 'csrfToken'];
    const { auth } = await tab(app);
    for (const key of keys) localStorage.setItem(key, 'of-A');
    await start(() => auth().login('b@example.test', 'made-up'));
    expect(keys.map(key => localStorage.getItem(key))).toEqual(keys.map(() => null));
  });

  it('a tab that sleeps in its turn: a clear text first, then the turn is handed on', async () => {
    useSharedLock();
    jar.identity = null;
    const { auth } = await tab(app);
    localStorage.setItem('ebda.turn.started', String(Date.now()));
    void navigator.locks
      .request('ebda-session-cookie', {}, () => new Promise(() => {}))
      .catch(() => undefined);
    const first = await start(() => auth().login('b@example.test', 'made-up'));
    await pass(16_000);
    expect((first.end as Error).message).toBe('signInBusy');
    expect(calls).not.toContain('login');
    await pass(45_000);
    const second = await start(() => auth().login('b@example.test', 'made-up'));
    await pass(10_000);
    expect(second.end).toBe('done');
    expect({ shown: auth().user?.id, ...jar }).toEqual({ shown: 'B', identity: 'B', store: 'B' });
  });

  it('a tab that wakes up after its turn was taken puts the Store cookie right', async () => {
    useSharedLock();
    const turn = await import('@ebda/ui/session-watch');
    let lateAnswer!: () => void;
    const done = vi.fn();
    const asleep = turn.renewInTurn({
      token: async () => ({ access_token: tok(jar.identity!) }),
      // A sleeping tab cannot stop its request: the answer still arrives.
      exchange: async token => {
        if (subOf(token) === 'A') await new Promise<void>(resolve => (lateAnswer = resolve));
        jar.store = subOf(token);
      },
      done,
    });
    const end = asleep.catch(() => 'lost');
    await pass(0);
    void navigator.locks.request('ebda-session-cookie', { steal: true }, async () => {
      jar = { identity: 'B', store: 'B' };
      lateAnswer();
      await new Promise(resolve => setTimeout(resolve, 10));
      expect(jar.store).toBe('A');
    });
    await pass(1_000);
    expect(await end).toBe('lost');
    expect(jar).toEqual({ identity: 'B', store: 'B' });
    expect(done).not.toHaveBeenCalled();
  });

  it('before the second factor: a late answer about the person before opens nothing', async () => {
    jar.store = 'A';
    held.add('me');
    const { auth } = await tab(app);
    await start(() => auth().login('b@example.test', 'two-factor'));
    await letThrough();
    await pass(60_000);
    expect(auth().user).toBeNull();
    expect(calls.filter(c => c === 'me')).toHaveLength(1);
  });

  it('an accepted sign-in hides the person before and stops the retries at once', async () => {
    nav.path = '/orders';
    jar.store = 'A';
    const { auth } = await tab(app);
    down = true;
    await act(async () => void window.dispatchEvent(new Event('offline')));
    await pass(1_000);
    while (!auth().connection.visible) await pass(500);
    expect(auth().user?.id).toBe('A');
    down = false;
    held.add('session');
    await start(() => auth().login('b@example.test', 'made-up'));
    expect({ shown: auth().user, line: auth().connection.visible }).toEqual({
      shown: null,
      line: false,
    });
    calls = [];
    await pass(20_000);
    expect(calls).toEqual([]);
    await letThrough();
    expect(auth().user?.id).toBe('B');
  });

  it('a sign-out without a connection ends the waiting too', async () => {
    nav.path = '/orders';
    jar.store = 'A';
    const { auth } = await tab(app);
    down = true;
    await act(async () => void window.dispatchEvent(new Event('offline')));
    await pass(1_000);
    await start(() => auth().logout());
    expect({
      shown: auth().user,
      waits: auth().isLoading,
      line: auth().connection.visible,
    }).toEqual({ shown: null, waits: false, line: false });
    calls = [];
    await pass(120_000);
    expect(calls).toEqual([]);
  });

  it('a slow renewal does not bring a signed-out session back', async () => {
    nav.path = '/orders';
    jar.store = 'A';
    const { auth, api } = await tab(app);
    jar.store = null;
    held.add('session');
    await act(async () => {
      void api.apiGet('/api/v1/admin/stores');
      await vi.advanceTimersByTimeAsync(0);
    });
    await start(() => auth().logout());
    await pass(2_000);
    await letThrough();
    await pass(2_000);
    expect({ shown: auth().user, ...jar }).toEqual({ shown: null, identity: null, store: null });
  });

  it('only the newest check decides', async () => {
    nav.path = '/orders';
    jar.store = 'A';
    const { auth } = await tab(app);
    const check = () =>
      act(async () => {
        window.dispatchEvent(new Event('offline'));
        await vi.advanceTimersByTimeAsync(0);
      });
    held.add('me');
    await check();
    held.clear();
    rights = ['orders'];
    await check();
    expect(auth().user).toMatchObject({ permissions: ['orders'] });
    await letThrough();
    expect(auth().user).toMatchObject({ permissions: ['orders'] });
  });

  it('a fresh token refused without a reason: never signed out, and a way out after a while', async () => {
    nav.path = '/orders';
    freshTokenRefused = true;
    const { auth } = await tab(app);
    expect(auth().connection.offerSignIn).toBe(false);
    await pass(60_000);
    expect(auth().connection.offerSignIn).toBe(true);
    await pass(600_000);
    expect(nav.push).not.toHaveBeenCalled();
    expect(localStorage.getItem('hadSession')).toBe('1');
    freshTokenRefused = false;
    await pass(120_000);
    expect(auth().user?.id).toBe('A');
    expect(auth().connection.offerSignIn).toBe(false);
  });
});

it('orders: the shops of one person are never offered to the next one', async () => {
  jar.store = 'A';
  vi.resetModules();
  const { AuthProvider, useAuth } = await import('@orders/lib/auth');
  const { StoreProvider, useStore } = await import('@orders/contexts/StoreContext');
  const seen: string[] = [];
  const view = renderHook(
    () => {
      const auth = useAuth();
      const shops = useStore();
      seen.push(
        `${auth.user?.id ?? '-'}:${shops.stores.map(s => s.id).join()}:${shops.selectedStoreId}`
      );
      return { auth, shops };
    },
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <AuthProvider>
          <StoreProvider>{children}</StoreProvider>
        </AuthProvider>
      ),
    }
  );
  await pass(0);
  expect(seen.at(-1)).toBe('A:s-A:s-A');
  held.add('stores');
  await start(() => view.result.current.auth.login('b@example.test', 'made-up'));
  await pass(1_000);
  expect(seen.at(-1)).toBe('B::null');
  await letThrough();
  expect(seen.at(-1)).toBe('B:s-B:s-B');
  expect(seen.filter(s => /^(B|-):.*s-A/.test(s))).toEqual([]);
});
