// STORE-QA-119 / SHOPPER-AUTH (Amelia, 2026-12-01: "it let me in, then logged me out"), on workerd (rule 24).
//
// The shopper session cookies were set by api.ebda.app with SameSite=None: third-party on a merchant custom domain, so a
// browser that blocks third-party cookies (Safari ITP, any 3PC block) kept nothing and the next /auth/me signed the shopper
// out. The storefront's REAL `/api/v1` proxy route handler runs here against a fake upstream API, with a cookie jar that
// blocks third-party cookies: sign in -> account -> reload -> refresh -> logout, on the custom domain, www and <slug>.ebda.app.
// The control proves the jar drops the cookies the API sets today. The API half (resolveClientAddress) is the real module.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET, POST } from '../../web/src/app/api/v1/[...path]/route';
import { CLIENT_IP_HEADER, SSR_AUTH_HEADER, resolveClientAddress } from '../src/cf/ssr-client-ip';

/** What api.ebda.app sets today (auth.routes.ts cookie options): cross-site. */
const UPSTREAM_SET = [
  'token=ACCESS1; Max-Age=31536000; Path=/; HttpOnly; Secure; SameSite=None',
  'refresh_token=REFRESH1; Max-Age=31536000; Path=/; HttpOnly; Secure; SameSite=None',
];
/** What the API's logout / failed refresh sends (clearCookie with the set-time attributes). */
const UPSTREAM_CLEAR = [
  'token=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; Secure; SameSite=None',
  'refresh_token=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; Secure; SameSite=None',
];

/** A browser that blocks third-party cookies: keeps a Set-Cookie only if host-only for the page host and not SameSite=None. */
class Jar {
  cookies = new Map<string, string>();
  constructor(private readonly host: string) {}
  store(setCookies: string[]) {
    for (const c of setCookies) {
      const [pair, ...attrs] = c.split(';').map(s => s.trim());
      const eq = pair!.indexOf('=');
      const name = pair!.slice(0, eq);
      const value = pair!.slice(eq + 1);
      const lower = attrs.map(a => a.toLowerCase());
      if (lower.some(a => a.startsWith('domain=') && a.slice(7).replace(/^\./, '') !== this.host))
        continue;
      if (lower.includes('samesite=none')) continue;
      if (/expires=thu, 01 jan 1970/i.test(c) || value === '') this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }
  header() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }
}

type Seen = { url: string; headers: Headers }[];
function fakeApi(seen: Seen) {
  let access = 'ACCESS1';
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init: RequestInit) => {
      const headers = new Headers(init.headers);
      seen.push({ url: input, headers });
      const path = new URL(input).pathname;
      const h = new Headers({ 'content-type': 'application/json' });
      const cookie = headers.get('cookie') ?? '';
      if (path.endsWith('/auth/login')) {
        for (const c of UPSTREAM_SET) h.append('set-cookie', c);
        return new Response('{"success":true,"data":{"user":{"role":"customer"}}}', { headers: h });
      }
      if (path.endsWith('/auth/refresh')) {
        if (!/refresh_token=REFRESH/.test(cookie))
          return new Response('{"success":false}', { status: 401, headers: h });
        access = 'ACCESS2';
        h.append('set-cookie', UPSTREAM_SET[0]!.replace('ACCESS1', access));
        h.append('set-cookie', UPSTREAM_SET[1]!.replace('REFRESH1', 'REFRESH2'));
        return new Response('{"success":true,"data":{"refreshed":true}}', { headers: h });
      }
      if (path.endsWith('/auth/logout')) {
        for (const c of UPSTREAM_CLEAR) h.append('set-cookie', c);
        return new Response('{"success":true}', { headers: h });
      }
      if (path.endsWith('/auth/me')) {
        const ok = cookie.includes(`token=${access}`);
        return new Response(
          ok ? '{"success":true,"data":{"user":{"role":"customer"}}}' : '{"success":false}',
          {
            status: ok ? 200 : 401,
            headers: h,
          }
        );
      }
      return new Response('{}', { status: 404, headers: h });
    })
  );
}
afterEach(() => vi.unstubAllGlobals());

const HOSTS = [
  ['custom domain', 'ameliaaurum.com'],
  ['custom domain www', 'www.ameliaaurum.com'],
  ['<slug>.ebda.app', 'ameliaaurum.ebda.app'],
] as const;

describe.each(HOSTS)('shopper session on the %s (%s), third-party cookies blocked', (_l, host) => {
  const call = (method: typeof GET, path: string, jar: Jar, init: RequestInit = {}) =>
    method(
      new Request(`https://${host}/api/v1${path}`, {
        ...init,
        headers: { host, cookie: jar.header(), 'content-type': 'application/json' },
      }),
      { params: Promise.resolve({ path: path.replace(/^\//, '').split('/') }) }
    );

  it('control: the cookies the API sets today are dropped by this browser (the bug)', () => {
    const jar = new Jar(host);
    jar.store(UPSTREAM_SET);
    expect(jar.cookies.size).toBe(0);
  });

  it('sign in -> account -> reload -> refresh -> logout, all first-party; no api.ebda.app cookie needed', async () => {
    const seen: Seen = [];
    fakeApi(seen);
    const jar = new Jar(host);

    const login = await call(POST, '/auth/login', jar, { method: 'POST', body: '{}' });
    expect(login.status).toBe(200);
    for (const c of login.headers.getSetCookie()) {
      expect(c).not.toMatch(/domain=/i);
      expect(c).toMatch(/samesite=lax/i);
      expect(c).toMatch(/; secure/i);
      expect(c).toMatch(/httponly/i);
    }
    jar.store(login.headers.getSetCookie());
    expect([...jar.cookies.keys()].sort()).toEqual(['refresh_token', 'token']);

    // the account page asks who this is, then the shopper reloads: still signed in
    expect((await call(GET, '/auth/me', jar)).status).toBe(200);
    expect((await call(GET, '/auth/me', jar)).status).toBe(200);

    // refresh through the proxy rotates the first-party cookies; the new access token is accepted
    const refreshed = await call(POST, '/auth/refresh', jar, { method: 'POST', body: '{}' });
    expect(refreshed.status).toBe(200);
    jar.store(refreshed.headers.getSetCookie());
    expect(jar.cookies.get('token')).toBe('ACCESS2');
    expect((await call(GET, '/auth/me', jar)).status).toBe(200);

    // every upstream call went to the API under /api/v1, never anywhere else
    for (const s of seen)
      expect(
        s.url.startsWith('http://localhost:4000/api/v1/') ||
          s.url.startsWith('https://api.ebda.app/api/v1/')
      ).toBe(true);

    // logout clears the first-party cookies, and the shopper is signed out
    const out = await call(POST, '/auth/logout', jar, { method: 'POST', body: '{}' });
    jar.store(out.headers.getSetCookie());
    expect(jar.cookies.size).toBe(0);
    expect((await call(GET, '/auth/me', jar)).status).toBe(401);
  });

  it('refuses a dot segment instead of climbing out of /api/v1 (no proxy-to-anywhere)', async () => {
    const seen: Seen = [];
    fakeApi(seen);
    const jar = new Jar(host);
    for (const p of [
      ['..', 'health'],
      ['public', '..', '..', 'internal'],
      ['.', 'auth', 'me'],
      [''],
    ]) {
      const r = await GET(new Request(`https://${host}/api/v1/x`, { headers: { host } }), {
        params: Promise.resolve({ path: p }),
      });
      expect(r.status).toBe(404);
    }
    expect(seen).toHaveLength(0);
    void jar;
  });
});

describe('API: a proxied browser request keeps its shopper address but is never a trusted render', () => {
  const SECRET = 'test-revalidate-secret';
  /** The real chain: storefront fetch wrapper (v1 + v2 signatures) -> proxy route -> the API's resolveClientAddress. */
  async function relayed(method: 'GET' | 'POST', path: string) {
    const fwd = await import('../../web/ssr-client-address');
    const seen: Seen = [];
    fakeApi(seen); // the wrapper's inner fetch
    fwd.__resetForTests();
    expect(fwd.installApiFetchForwarding('http://localhost:4000')).toBe(true);
    const host = 'ameliaaurum.com';
    const req = new Request(`https://${host}/api/v1/${path}`, {
      method,
      headers: { host, 'cf-connecting-ip': '203.0.113.7' },
      body: method === 'POST' ? '{}' : undefined,
    });
    const handler = method === 'POST' ? POST : GET;
    await fwd.withClientAddress(req, SECRET, () =>
      handler(req, { params: Promise.resolve({ path: path.split('?')[0]!.split('/') }) })
    );
    fwd.__resetForTests();
    const up = seen[0]!;
    const atApi = new URL(up.url);
    const h = new Headers(up.headers);
    h.set('cf-connecting-ip', '2a06:98c0:3600::103'); // what Cloudflare sees: the storefront Worker's egress
    return resolveClientAddress(
      new Request(`https://api.ebda.app${atApi.pathname}${atApi.search}`, {
        method,
        headers: h,
        body: method === 'POST' ? '{}' : undefined,
      }),
      SECRET
    );
  }

  it('sign-in: the shopper address is honoured (no shared egress bucket), never trusted, the hop flag is stripped', async () => {
    const r = await relayed('POST', 'auth/login');
    expect(r).toMatchObject({ ip: '203.0.113.7', forwarded: true });
    expect(r.request.headers.has('x-ebda-proxy-hop')).toBe(false);
    expect(r.request.headers.has('x-ebda-trusted-ssr')).toBe(false);
  });

  it('an anonymous catalogue read relayed for a browser is NOT a trusted render either (only a server render is)', async () => {
    const r = await relayed('GET', 'public/products?limit=1');
    expect(r).toMatchObject({ ip: '203.0.113.7', forwarded: true });
    expect(r.request.headers.has('x-ebda-trusted-ssr')).toBe(false);
  });

  it('the hop flag without a valid signature buys nothing', async () => {
    const forged = await resolveClientAddress(
      new Request('https://api.ebda.app/api/v1/auth/login', {
        method: 'POST',
        headers: {
          'cf-connecting-ip': '9.9.9.9',
          [CLIENT_IP_HEADER]: '203.0.113.7',
          [SSR_AUTH_HEADER]: 'ab'.repeat(32),
          'x-ebda-proxy-hop': '1',
        },
      }),
      SECRET
    );
    expect(forged.ip).toBe('9.9.9.9');
  });
});
