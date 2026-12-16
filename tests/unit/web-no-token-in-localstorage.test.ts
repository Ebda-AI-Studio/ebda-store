/**
 * Row 765: no session token is ever written to localStorage by the storefront.
 *
 * iOS WebKit used to mirror the refresh and access tokens into localStorage (an XSS-readable 365-day credential). The storefront now talks to its
 * own origin (`/api/v1` relay), so the HttpOnly cookies are first-party. Only apps/web/src/lib/legacy-session-tokens.ts may still touch the two
 * keys, and only to migrate a session that already holds one.
 *
 * Mutation recorded 2026-12-16: put `localStorage.setItem('refreshToken', ...)` back in persistLoginSession -> the source scan and the iOS runtime case go red.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const ROOT = join(__dirname, '../..');
const ORIGINAL_FETCH = globalThis.fetch;
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15';
const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0';
const ALLOWED = 'apps/web/src/lib/legacy-session-tokens.ts';

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.next') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.|\.spec\./.test(name)) out.push(p);
  }
  return out;
}

describe('no token is written to localStorage (source scan)', () => {
  it('only the legacy migration module may setItem a token key', () => {
    const offenders: string[] = [];
    for (const dir of ['apps/web/src', 'packages/ui/src']) {
      for (const file of walk(join(ROOT, dir))) {
        const rel = relative(ROOT, file);
        if (rel === ALLOWED) continue;
        const text = readFileSync(file, 'utf8');
        // a literal key, or one of the old named constants, as the first argument of setItem
        if (
          /setItem\(\s*['"`](refreshToken|accessToken|token)['"`]/.test(text) ||
          /setItem\(\s*(ACCESS_TOKEN_KEY|REFRESH_TOKEN_KEY)\b/.test(text)
        )
          offenders.push(rel);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('the allowed module writes only inside keepLegacyRotation, and only when a legacy refresh token is already stored', () => {
    const text = readFileSync(join(ROOT, ALLOWED), 'utf8');
    const writes = text.match(/localStorage\.setItem\(/g) ?? [];
    expect(writes.length).toBe(2);
    const fn = text.slice(text.indexOf('export function keepLegacyRotation'));
    expect(fn).toContain('localStorage.getItem(REFRESH_KEY) === null) return;');
    expect(text.slice(0, text.indexOf('export function keepLegacyRotation'))).not.toContain(
      'setItem('
    );
  });
});

function makeLocalStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, String(v)),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
    key: (i: number) => [...map.keys()][i] ?? null,
    get length() {
      return map.size;
    },
  } as unknown as Storage;
}
const store = makeLocalStorage();

function res(status: number, body: unknown = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    json: async () => body,
    clone() {
      return this;
    },
  } as unknown as Response;
}
const refreshBodies = () =>
  (globalThis.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls
    .filter(([url]) => String(url).includes('/auth/refresh'))
    .map(([, init]) => JSON.parse(String((init as RequestInit).body)));

beforeEach(() => {
  vi.resetModules();
  store.clear();
  vi.stubGlobal('localStorage', store);
  vi.stubGlobal('window', { localStorage: store });
});
afterEach(() => {
  globalThis.fetch = ORIGINAL_FETCH;
  vi.unstubAllGlobals();
});

describe('a new session never starts a localStorage token (iOS runtime)', () => {
  it('a login answer that carries tokens leaves no refreshToken / accessToken key', async () => {
    vi.stubGlobal('navigator', { userAgent: IPHONE_UA });
    const { api } = await import('@web/lib/api');
    api.persistLoginSession({
      success: true,
      data: { refreshToken: 'rt-login', accessToken: 'at-login', csrfToken: 'csrf-1' },
    } as never);
    expect(store.getItem('refreshToken')).toBeNull();
    expect(store.getItem('accessToken')).toBeNull();
    expect(store.getItem('csrfToken')).toBe('csrf-1'); // the double-submit token is not a credential and stays
  });

  it('a refresh answer that carries tokens (no legacy session) leaves no token key', async () => {
    vi.stubGlobal('navigator', { userAgent: IPHONE_UA });
    globalThis.fetch = vi.fn(async (url: unknown) =>
      String(url).includes('/auth/refresh')
        ? res(200, {
            success: true,
            data: { refreshToken: 'rt-new', accessToken: 'at-new', refreshed: true },
          })
        : res(401, { success: false })
    ) as never;
    store.setItem('hadSession', '1'); // a signed-in browser, but no legacy token
    const { api } = await import('@web/lib/api');
    await api.getCart();
    expect(refreshBodies()[0]).toEqual({}); // nothing legacy to present: the cookie lane
    expect(store.getItem('refreshToken')).toBeNull();
    expect(store.getItem('accessToken')).toBeNull();
  });
});

describe('migration of a session that still holds a legacy token', () => {
  const legacy = () => {
    store.setItem('refreshToken', 'rt-legacy');
    store.setItem('accessToken', 'at-legacy');
  };
  const refreshAnswers = (answer: () => Response | Promise<Response>) => {
    globalThis.fetch = vi.fn(async (url: unknown) =>
      String(url).includes('/auth/refresh') ? answer() : res(401, { success: false })
    ) as never;
  };

  it('presents the legacy token exactly once and drops both keys when the API answers migrated', async () => {
    vi.stubGlobal('navigator', { userAgent: IPHONE_UA });
    legacy();
    refreshAnswers(() =>
      res(200, { success: true, data: { refreshed: true, migrated: true, csrfToken: 'c2' } })
    );
    const { api } = await import('@web/lib/api');
    await api.getCart();
    expect(refreshBodies()).toEqual([{ refreshToken: 'rt-legacy' }]);
    expect(store.getItem('refreshToken')).toBeNull();
    expect(store.getItem('accessToken')).toBeNull();
    expect(store.getItem('csrfToken')).toBe('c2');
  });

  it('equal-token cohort (the cookie already holds the same token): the API answers migrated with no pair, the keys go and are not rewritten', async () => {
    vi.stubGlobal('navigator', { userAgent: IPHONE_UA });
    legacy();
    refreshAnswers(() => res(200, { success: true, data: { refreshed: true, migrated: true } }));
    const { api } = await import('@web/lib/api');
    await api.getCart();
    await api.getCart();
    expect(store.getItem('refreshToken')).toBeNull();
    expect(store.getItem('accessToken')).toBeNull();
    // a second page load presents nothing legacy any more: the cookie lane
    expect(
      refreshBodies()
        .slice(1)
        .every(b => !('refreshToken' in b))
    ).toBe(true);
  });

  it('keeps the ROTATED token when the API could not install cookies (the old one is revoked server-side)', async () => {
    vi.stubGlobal('navigator', { userAgent: IPHONE_UA });
    legacy();
    refreshAnswers(() =>
      res(200, {
        success: true,
        data: { refreshed: true, refreshToken: 'rt-rotated', accessToken: 'at-rotated' },
      })
    );
    const { api } = await import('@web/lib/api');
    await api.getCart();
    expect(store.getItem('refreshToken')).toBe('rt-rotated');
    expect(store.getItem('accessToken')).toBe('at-rotated');
  });

  it('keeps the legacy token on a network error and on a 429; nobody is signed out', async () => {
    vi.stubGlobal('navigator', { userAgent: IPHONE_UA });
    legacy();
    refreshAnswers(() => {
      throw new TypeError('network down');
    });
    let { api } = await import('@web/lib/api');
    await api.getCart();
    expect(store.getItem('refreshToken')).toBe('rt-legacy');
    vi.resetModules();
    refreshAnswers(() => res(429));
    ({ api } = await import('@web/lib/api'));
    await api.getCart().catch(() => undefined);
    expect(store.getItem('refreshToken')).toBe('rt-legacy');
    expect(store.getItem('accessToken')).toBe('at-legacy');
  });

  it('drops a legacy token the server rejected (401): the session is genuinely over', async () => {
    vi.stubGlobal('navigator', { userAgent: IPHONE_UA });
    legacy();
    refreshAnswers(() => res(401));
    const { api } = await import('@web/lib/api');
    await api.getCart();
    expect(store.getItem('refreshToken')).toBeNull();
    expect(store.getItem('accessToken')).toBeNull();
  });

  it('residue on a non-iOS browser is removed and never presented', async () => {
    vi.stubGlobal('navigator', { userAgent: DESKTOP_UA });
    legacy();
    refreshAnswers(() => res(401));
    const { api } = await import('@web/lib/api');
    await api.getCart();
    expect(refreshBodies()[0]).toEqual({});
    expect(store.getItem('refreshToken')).toBeNull();
  });

  it('logout drops the legacy token', async () => {
    vi.stubGlobal('navigator', { userAgent: IPHONE_UA });
    legacy();
    globalThis.fetch = vi.fn(async () => res(200, { success: true })) as never;
    const { api } = await import('@web/lib/api');
    await api.logout();
    expect(store.getItem('refreshToken')).toBeNull();
    expect(store.getItem('accessToken')).toBeNull();
  });
});
