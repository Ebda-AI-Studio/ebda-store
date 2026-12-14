/**
 * Ruling RL-SSR-IP-6: a storefront server render is charged to the shopper's address, and nothing on the
 * internet can choose the address the API counts.
 *  - apps/web/ssr-client-address.ts signs the shopper address on API-origin fetches;
 *  - apps/api/src/cf/ssr-client-ip.ts strips, verifies and applies it before Express;
 *  - publicLimiter / storeResolveLimiter key on the address and never pool requests with none.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express, { type RequestHandler } from 'express';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  CLIENT_IP_HEADER,
  NO_CLIENT_ADDRESS_HEADER,
  SSR_AUTH_HEADER,
  SSR_BACKGROUND_HEADER,
  SSR_FORWARD_ROUTES,
  SSR_V2_HEADER,
  TRUSTED_SSR_HEADER,
  trustedSsrRequests,
  __resetSsrClientIpForTests,
  isForwardableRead,
  resolveClientAddress,
  shouldWarnNoSecret,
} from '@api/cf/ssr-client-ip';
import { publicLimiter, storeResolveLimiter } from '@api/middleware/security';
import {
  SSR_BACKGROUND_PER_STORE_CAP,
  applySsrBackgroundLimit,
  isTrustedSsr,
  ssrBackgroundOverCap,
  ssrWithinLocalBudget,
} from '@api/middleware/public-limiter-keys';
import {
  __resetForTests as resetStorefront,
  installApiFetchForwarding,
  withClientAddress,
} from '../../apps/web/ssr-client-address';
import { signLegacyV1ClientIp } from '../helpers/legacy-v1-signature';

const SECRET = 'test-revalidate-secret';
// public-limiter-keys.ts LOCAL_MAX_KEYS, restated: the test must fill the map past it
const LOCAL_KEY_CAP = 20_000;
const realFetchForTest = globalThis.fetch;
const API = 'https://api.ebda.app';
const WORKER_EGRESS = '2a06:98c0:3600::103';
const ROOT = join(__dirname, '../..');

function apiRequest(path: string, headers: Record<string, string>, method = 'GET'): Request {
  return new Request(API + path, { method, headers });
}

describe('API: forwarded shopper address (cf/ssr-client-ip.ts)', () => {
  it('a v1-only forward (address-only HMAC) is RETIRED: never believed, still stripped (row 766)', async () => {
    const auth = await signLegacyV1ClientIp(SECRET, '203.0.113.7');
    const r = await resolveClientAddress(
      apiRequest('/api/v1/public/products', {
        'cf-connecting-ip': WORKER_EGRESS,
        [CLIENT_IP_HEADER]: '203.0.113.7',
        [SSR_AUTH_HEADER]: auth,
      }),
      SECRET
    );
    expect(r).toMatchObject({ ip: WORKER_EGRESS, forwarded: false });
    expect(r.request.headers.get('x-forwarded-for')).toBe(WORKER_EGRESS);
    expect(r.request.headers.has(CLIENT_IP_HEADER)).toBe(false);
    expect(r.request.headers.has(SSR_AUTH_HEADER)).toBe(false);
  });

  it('a v1 signature plus the proxy-hop flag is refused on every route (the replay the hop flag used to widen)', async () => {
    const auth = await signLegacyV1ClientIp(SECRET, '203.0.113.7');
    for (const [method, path] of [
      ['POST', '/api/v1/auth/login'],
      ['GET', '/api/v1/public/products'],
      ['POST', '/api/v1/auth/forgot-password'],
    ] as const) {
      const r = await resolveClientAddress(
        apiRequest(
          path,
          {
            'cf-connecting-ip': WORKER_EGRESS,
            [CLIENT_IP_HEADER]: '203.0.113.7',
            [SSR_AUTH_HEADER]: auth,
            'x-ebda-proxy-hop': '1',
          },
          method
        ),
        SECRET
      );
      expect(r, `${method} ${path}`).toMatchObject({ ip: WORKER_EGRESS, forwarded: false });
    }
  });

  it.each([
    ['no signature', '203.0.113.7', null],
    ['a wrong signature', '203.0.113.7', 'ab'.repeat(32)],
    ['a signature for another address', '203.0.113.7', 'sign:198.51.100.1'],
    ['a signature made with another secret', '203.0.113.7', 'other-secret'],
    ['a value that is not an IP', 'evil.example', 'sign:evil.example'],
  ])('ignores a forward from the internet with %s', async (_label, claimed, authSpec) => {
    let auth: string | null = authSpec;
    if (authSpec?.startsWith('sign:')) auth = await signLegacyV1ClientIp(SECRET, authSpec.slice(5));
    if (authSpec === 'other-secret') auth = await signLegacyV1ClientIp('other-secret', claimed);
    const headers: Record<string, string> = {
      'cf-connecting-ip': '198.51.100.50',
      'x-forwarded-for': '10.0.0.1',
      [CLIENT_IP_HEADER]: claimed,
    };
    if (auth) headers[SSR_AUTH_HEADER] = auth;
    const r = await resolveClientAddress(apiRequest('/api/v1/public/products', headers), SECRET);
    expect(r).toMatchObject({ ip: '198.51.100.50', forwarded: false });
    expect(r.request.headers.get('x-forwarded-for')).toBe('198.51.100.50');
    expect(r.request.headers.has(CLIENT_IP_HEADER)).toBe(false);
    expect(r.request.headers.has(SSR_AUTH_HEADER)).toBe(false);
  });

  it('trusts nothing when the API has no REVALIDATE_SECRET, and says so once', async () => {
    const auth = await signLegacyV1ClientIp(SECRET, '203.0.113.7');
    const r = await resolveClientAddress(
      apiRequest('/api/v1/public/products', {
        'cf-connecting-ip': WORKER_EGRESS,
        [CLIENT_IP_HEADER]: '203.0.113.7',
        [SSR_AUTH_HEADER]: auth,
      }),
      undefined
    );
    expect(r).toMatchObject({ ip: WORKER_EGRESS, forwarded: false });
    __resetSsrClientIpForTests();
    expect(shouldWarnNoSecret(SECRET)).toBe(false);
    expect([
      shouldWarnNoSecret(undefined),
      shouldWarnNoSecret(''),
      shouldWarnNoSecret(undefined),
    ]).toEqual([true, false, false]);
    const worker = readFileSync(join(ROOT, 'apps/api/src/worker.ts'), 'utf8');
    expect(worker).toMatch(
      /if \(shouldWarnNoSecret\(secret\)\) \{\s*logger\.error\(\s*'SSR client address OFF: REVALIDATE_SECRET/
    );
  });

  it.each([
    ['POST', '/api/v1/auth/login'],
    ['POST', '/api/v1/public/products'],
    ['GET', '/api/v1/public/orders'],
    ['GET', '/api/v1/public/cart'],
    ['GET', '/api/v1/stores/s1/orders'],
  ])(
    'ignores a VALID forward on %s %s (not an anonymous storefront read)',
    async (method, path) => {
      const auth = await signLegacyV1ClientIp(SECRET, '203.0.113.7');
      const r = await resolveClientAddress(
        apiRequest(
          path,
          {
            'cf-connecting-ip': WORKER_EGRESS,
            [CLIENT_IP_HEADER]: '203.0.113.7',
            [SSR_AUTH_HEADER]: auth,
          },
          method
        ),
        SECRET
      );
      expect(r).toMatchObject({ ip: WORKER_EGRESS, forwarded: false });
      expect(r.request.headers.has(SSR_AUTH_HEADER)).toBe(false);
    }
  );

  it('a signed `none` is NOT honoured any more: an unknown client address keeps full limiting (DO-BUDGET-2)', async () => {
    const none = await signLegacyV1ClientIp(SECRET, 'none');
    const r = await resolveClientAddress(
      apiRequest('/api/v1/public/store/resolve', {
        'cf-connecting-ip': WORKER_EGRESS,
        [CLIENT_IP_HEADER]: 'none',
        [SSR_AUTH_HEADER]: none,
      }),
      SECRET
    );
    expect(r).toMatchObject({ ip: WORKER_EGRESS, forwarded: false });
    expect(r.request.headers.get('x-forwarded-for')).toBe(WORKER_EGRESS);
    expect(r.request.headers.has(TRUSTED_SSR_HEADER)).toBe(false);
  });

  it('deletes a typed X-Forwarded-For when there is no cf-connecting-ip and no valid forward', async () => {
    const r = await resolveClientAddress(
      apiRequest('/api/v1/public/products', { 'x-forwarded-for': '6.6.6.6' }),
      SECRET
    );
    expect(r.ip).toBeNull();
    expect(r.request.headers.has('x-forwarded-for')).toBe(false);
    expect(r.request.headers.get(NO_CLIENT_ADDRESS_HEADER)).toBe('1');
    // and a caller can never set the marker itself
    const typed = await resolveClientAddress(
      apiRequest('/api/v1/public/products', {
        'cf-connecting-ip': '198.51.100.50',
        [NO_CLIENT_ADDRESS_HEADER]: '1',
      }),
      SECRET
    );
    expect(typed.ip).toBe('198.51.100.50');
    expect(typed.request.headers.has(NO_CLIENT_ADDRESS_HEADER)).toBe(false);
  });

  it('every GET route of the storefront render routers is classified (forward or own)', () => {
    const routes = new Set<string>();
    for (const f of ['routes/public.routes.ts', 'routes/public-store-layout.routes.ts']) {
      const src = readFileSync(join(ROOT, 'apps/api/src', f), 'utf8');
      for (const m of src.matchAll(/router\.(?:get|head)\(\s*'([^']+)'/g)) routes.add(m[1]);
    }
    // The guest order-status router is mounted at /public/order-status, so its paths carry that prefix (Ruling WA-COD-V2-2).
    const status = readFileSync(
      join(ROOT, 'apps/api/src/routes/order-status-public.routes.ts'),
      'utf8'
    );
    for (const m of status.matchAll(/router\.(?:get|head)\(\s*'([^']+)'/g))
      routes.add(`/order-status${m[1]}`);
    expect(routes.size).toBeGreaterThan(10);
    const unclassified = [...routes].filter(r => !(r in SSR_FORWARD_ROUTES));
    expect(unclassified, 'classify these in SSR_FORWARD_ROUTES (cf/ssr-client-ip.ts)').toEqual([]);
    const stale = Object.keys(SSR_FORWARD_ROUTES).filter(r => !routes.has(r));
    expect(stale, 'SSR_FORWARD_ROUTES names a route that no longer exists').toEqual([]);
    expect(isForwardableRead('GET', '/api/v1/public/stores/abc/layout')).toBe(true);
    expect(isForwardableRead('HEAD', '/api/v1/public/products/x')).toBe(true);
    expect(isForwardableRead('GET', '/api/v1/public/stores/abc/builder-preview')).toBe(false);
  });
});

describe('storefront: API-origin fetches carry the signed shopper address (apps/web/ssr-client-address.ts)', () => {
  const realFetch = globalThis.fetch;
  const seen: Array<{ url: string; headers: Headers; init?: RequestInit }> = [];
  beforeAll(() => {
    resetStorefront();
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      seen.push({ url, headers: new Headers(init?.headers), init });
      return new Response('ok');
    }) as typeof fetch;
    installApiFetchForwarding(API);
  });
  afterEach(() => {
    seen.length = 0;
  });
  afterAll(() => {
    globalThis.fetch = realFetch;
    resetStorefront();
  });

  it('adds both headers to API-origin fetches only, and keeps other init fields', async () => {
    const shopper = new Request('https://storedemo.ebda.app/', {
      headers: { 'cf-connecting-ip': '203.0.113.7' },
    });
    await withClientAddress(shopper, SECRET, async () => {
      await new Promise(r => setTimeout(r, 1)); // across an async boundary, like a render
      await fetch(`${API}/api/v1/public/products`, {
        headers: { 'x-store-id': 's1' },
        next: { revalidate: 60 },
      } as RequestInit);
      await fetch('https://cdn.example.com/x.png');
      await fetch(new Request(`${API}/api/v1/public/categories`));
    });
    await fetch(`${API}/api/v1/public/tags`); // outside any request
    const [products, cdn, categories, outside] = seen;
    expect(products.headers.get(CLIENT_IP_HEADER)).toBe('203.0.113.7');
    // v2 only: the retired v1 header (x-ebda-ssr-auth) must never come back (register row 768).
    expect(products.headers.get(SSR_V2_HEADER)).toMatch(/^\d+\.[0-9a-f]{64}$/);
    expect(products.headers.has(SSR_AUTH_HEADER)).toBe(false);
    expect(products.headers.get('x-store-id')).toBe('s1');
    expect((products.init as { next?: unknown }).next).toEqual({ revalidate: 60 });
    expect(categories.headers.get(SSR_V2_HEADER)).toMatch(/^\d+\.[0-9a-f]{64}$/);
    expect(categories.headers.has(SSR_AUTH_HEADER)).toBe(false);
    expect(cdn.headers.has(CLIENT_IP_HEADER)).toBe(false);
    expect(cdn.headers.has(SSR_AUTH_HEADER)).toBe(false);
    expect(outside.headers.has(CLIENT_IP_HEADER)).toBe(false);
  });

  it('the signature the real web fetch wrapper sends is trusted by the API, and only under that secret and request', async () => {
    const shopper = new Request('https://storedemo.ebda.app/', {
      headers: { 'cf-connecting-ip': '203.0.113.7' },
    });
    await withClientAddress(shopper, SECRET, () =>
      fetch(`${API}/api/v1/public/products?page=2`, {
        headers: { 'x-store-domain': 'shop.ebda.app' },
      })
    );
    const sent = Object.fromEntries(seen[0].headers);
    const arrive = async (path: string, secret: string) =>
      (
        await resolveClientAddress(
          apiRequest(path, { ...sent, 'cf-connecting-ip': WORKER_EGRESS }),
          secret
        )
      ).request.headers.get(TRUSTED_SSR_HEADER) === '1';
    expect(await arrive('/api/v1/public/products?page=2', SECRET)).toBe(true);
    expect(await arrive('/api/v1/public/products?page=2', 'other')).toBe(false);
    expect(await arrive('/api/v1/public/products?page=3', SECRET)).toBe(false);
  });

  it('adds neither header with no secret; with no shopper address it forwards only a v2 `none` marker (no address, no v1)', async () => {
    const withIp = new Request('https://storedemo.ebda.app/', {
      headers: { 'cf-connecting-ip': '203.0.113.7' },
    });
    await withClientAddress(withIp, undefined, () => fetch(`${API}/api/v1/public/products`));
    const noIp = new Request('https://storedemo.ebda.app/'); // OpenNext background revalidation
    await withClientAddress(noIp, SECRET, () => fetch(`${API}/api/v1/public/store/resolve`));
    expect(seen[0].headers.has(CLIENT_IP_HEADER)).toBe(false);
    expect(seen[0].headers.has(SSR_AUTH_HEADER)).toBe(false);
    expect(seen[0].headers.has(SSR_V2_HEADER)).toBe(false); // no secret: nothing signed
    expect(seen[1].headers.has(CLIENT_IP_HEADER)).toBe(false);
    expect(seen[1].headers.has(SSR_AUTH_HEADER)).toBe(false);
    expect(seen[1].headers.has(SSR_V2_HEADER)).toBe(true);
  });

  it('does not follow a redirect with the signed headers unless the caller asked to', async () => {
    const shopper = new Request('https://storedemo.ebda.app/', {
      headers: { 'cf-connecting-ip': '203.0.113.7' },
    });
    await withClientAddress(shopper, SECRET, async () => {
      await fetch(`${API}/api/v1/public/products`);
      await fetch(new Request(`${API}/api/v1/public/categories`));
      await fetch(`${API}/api/v1/public/tags`, { redirect: 'follow' });
      await fetch('https://cdn.example.com/x.png');
    });
    expect(seen.map(s => s.init?.redirect)).toEqual(['manual', 'manual', 'follow', undefined]);
  });
});

describe("storefront wrapper sits BELOW Next's fetch cache (the forward headers never enter its key)", () => {
  const NEXT_PATCH = Symbol.for('next-patch');
  const realFetch = globalThis.fetch;
  const net: Headers[] = [];
  afterEach(() => {
    globalThis.fetch = realFetch;
    delete (globalThis as Record<symbol, unknown>)[NEXT_PATCH];
    resetStorefront();
    net.length = 0;
  });
  const fakeNetwork = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    net.push(new Headers(init?.headers));
    return new Response('ok');
  }) as typeof fetch;

  it('the forward headers WOULD split the cache key if Next saw them (why the order matters)', async () => {
    const { IncrementalCache } = await import('next/dist/server/lib/incremental-cache');
    const key = (headers: Record<string, string>) =>
      IncrementalCache.prototype.generateCacheKey.call(
        { fetchCacheKeyPrefix: '' },
        `${API}/api/v1/public/products`,
        {
          headers,
        }
      );
    const a = await signLegacyV1ClientIp(SECRET, '203.0.113.1');
    const b = await signLegacyV1ClientIp(SECRET, '203.0.113.2');
    expect(await key({ [CLIENT_IP_HEADER]: '203.0.113.1', [SSR_AUTH_HEADER]: a })).not.toBe(
      await key({ [CLIENT_IP_HEADER]: '203.0.113.2', [SSR_AUTH_HEADER]: b })
    );
  });

  it("Next's real patchFetch, applied after our install (as on workerd), wraps us: Next keys the caller's init, the network gets the headers", async () => {
    globalThis.fetch = fakeNetwork;
    expect(installApiFetchForwarding(API)).toBe(true);
    const ours = globalThis.fetch;
    // patchFetch() = createPatchedFetcher(createDedupeFetch(globalThis.fetch)); the dedupe layer needs React's
    // server build, so the test applies the cache layer itself, over whatever globalThis.fetch is at that moment.
    const { createPatchedFetcher } = await import('next/dist/server/lib/patch-fetch');
    const noStore = { getStore: () => undefined };
    globalThis.fetch = createPatchedFetcher(globalThis.fetch, {
      workAsyncStorage: noStore,
      workUnitAsyncStorage: noStore,
    } as never) as typeof fetch;
    const nextFetch = globalThis.fetch as typeof fetch & { _nextOriginalFetch?: unknown };
    expect(nextFetch).not.toBe(ours); // Next is the outer layer
    expect(typeof nextFetch._nextOriginalFetch).toBe('function');
    const { IncrementalCache } = await import('next/dist/server/lib/incremental-cache');
    const keys: string[] = [];
    for (const ip of ['203.0.113.1', '203.0.113.2']) {
      const shopper = new Request('https://storedemo.ebda.app/', {
        headers: { 'cf-connecting-ip': ip },
      });
      const init: RequestInit = { headers: { 'x-store-id': 's1' } };
      await withClientAddress(shopper, SECRET, () => fetch(`${API}/api/v1/public/products`, init));
      // What Next keys on is the caller's init at its own layer: the same for both shoppers.
      keys.push(
        await IncrementalCache.prototype.generateCacheKey.call(
          { fetchCacheKeyPrefix: '' },
          `${API}/api/v1/public/products`,
          init
        )
      );
    }
    expect(keys[0]).toBe(keys[1]);
    expect(net.map(h => h.get(CLIENT_IP_HEADER))).toEqual(['203.0.113.1', '203.0.113.2']);
  });

  it('refuses to install (forwards nothing) when Next has already patched fetch', async () => {
    globalThis.fetch = fakeNetwork;
    (globalThis as Record<symbol, unknown>)[NEXT_PATCH] = true;
    expect(installApiFetchForwarding(API)).toBe(false);
    expect(globalThis.fetch).toBe(fakeNetwork);
  });
});

describe('limiters key on the resolved address (real storefront wrapper -> API resolution -> Express)', () => {
  let server: Server;
  let base: string;
  const realFetch = globalThis.fetch;
  beforeAll(async () => {
    const app = express();
    // One connection per request: undici pools sockets, and under host load a pooled socket the server had already
    // closed (keep-alive timeout) was reused -> "fetch failed / SocketError: other side closed" (26/26 alone, 3 failed
    // in the loaded pre-push run).
    app.use((_req, res, next) => {
      res.setHeader('Connection', 'close');
      next();
    });
    app.set('trust proxy', 1); // as the Worker's Express: X-Forwarded-For is set by worker.ts only
    // app.ts: a verified no-shopper render is limited per store (Ruling DO-BUDGET-2b).
    app.use((req, res, next) => {
      if (req.headers[SSR_BACKGROUND_HEADER] !== undefined) {
        delete req.headers[SSR_BACKGROUND_HEADER];
        if (applySsrBackgroundLimit(req, res)) return;
      }
      next();
    });
    // app.ts: the Worker's no-address marker leaves req.ip empty (workers-test/search-limiter-key.test.ts proves the
    // whole chain on workerd).
    app.use((req, _res, next) => {
      if (req.headers[NO_CLIENT_ADDRESS_HEADER])
        Object.defineProperty(req, 'ip', { value: undefined });
      next();
    });
    app.get('/api/v1/public/products', publicLimiter, (_req, res) => res.json({ ok: true }));
    app.get('/api/v1/public/store/resolve', publicLimiter, storeResolveLimiter, (_req, res) =>
      res.json({ ok: true })
    );
    await new Promise<void>(r => {
      server = app.listen(0, r);
    });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    // The storefront Worker's outbound network: the API Worker sees the storefront's egress address as
    // cf-connecting-ip and resolves the forward (cf/ssr-client-ip.ts) before Express.
    resetStorefront();
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const headers = new Headers(init?.headers);
      headers.set('cf-connecting-ip', WORKER_EGRESS);
      const { request } = await resolveClientAddress(new Request(url, { headers }), SECRET);
      const xff = request.headers.get('x-forwarded-for');
      const marker = request.headers.get(NO_CLIENT_ADDRESS_HEADER);
      const out: Record<string, string> = {};
      const storeDomain = request.headers.get('x-store-domain');
      if (storeDomain) out['x-store-domain'] = storeDomain;
      const bg = request.headers.get(SSR_BACKGROUND_HEADER);
      if (bg) out[SSR_BACKGROUND_HEADER] = bg;
      if (xff) out['x-forwarded-for'] = xff;
      if (marker) out[NO_CLIENT_ADDRESS_HEADER] = marker;
      return realFetch(base + new URL(url).pathname, { headers: out });
    }) as typeof fetch;
    installApiFetchForwarding(API);
  });
  afterAll(async () => {
    globalThis.fetch = realFetch;
    resetStorefront();
    await new Promise<void>(r => server.close(() => r()));
  });

  /** One server-side API fetch made while rendering for `shopper` (null = no shopper: background revalidation). */
  async function renderFor(
    shopper: string | null,
    path: string,
    host = 'storedemo.ebda.app'
  ): Promise<Response> {
    const headers: Record<string, string> = shopper ? { 'cf-connecting-ip': shopper } : {};
    const incoming = new Request('https://storedemo.ebda.app/', { headers });
    return withClientAddress(incoming, SECRET, () =>
      fetch(`${API}${path}`, { headers: { 'x-store-domain': host } })
    );
  }
  const remaining = (r: Response) => Number(r.headers.get('ratelimit-remaining'));

  it('two shoppers rendered by the storefront get two publicLimiter budgets', async () => {
    const a1 = remaining(await renderFor('203.0.113.21', '/api/v1/public/products'));
    const a2 = remaining(await renderFor('203.0.113.21', '/api/v1/public/products'));
    const b1 = remaining(await renderFor('203.0.113.22', '/api/v1/public/products'));
    expect(a2).toBe(a1 - 1);
    expect(b1).toBe(a1);
  });

  it('two shoppers rendered by the storefront get two store-resolve budgets (30/min each, not one shared)', async () => {
    const statusA: number[] = [];
    for (let i = 0; i < 31; i++)
      statusA.push((await renderFor('203.0.113.61', '/api/v1/public/store/resolve')).status);
    expect(statusA.slice(0, 30).every(s => s === 200)).toBe(true);
    expect(statusA[30]).toBe(429);
    expect((await renderFor('203.0.113.62', '/api/v1/public/store/resolve')).status).toBe(200);
  });

  it('background renders of store A never throttle store B: 100 resolves for A, then B is still served (not one shared egress bucket)', async () => {
    const a: number[] = [];
    for (let i = 0; i < 100; i++)
      a.push((await renderFor(null, '/api/v1/public/store/resolve', 'bg-a.ebda.app')).status);
    expect(a.every(c => c === 200)).toBe(true); // the old behaviour 429'd the 31st
    expect((await renderFor(null, '/api/v1/public/store/resolve', 'bg-b.ebda.app')).status).toBe(
      200
    );
    // and a shopper's own bucket is untouched by background traffic
    expect((await renderFor('203.0.113.77', '/api/v1/public/store/resolve')).status).toBe(200);
  });

  it.each([
    ['publicLimiter', publicLimiter],
    ['storeResolveLimiter', storeResolveLimiter],
  ])('%s does not count (no shared bucket) a request with no address', async (_n, limiter) => {
    const app = express();
    // One connection per request: undici pools sockets, and under host load a pooled socket the server had already
    // closed (keep-alive timeout) was reused -> "fetch failed / SocketError: other side closed" (26/26 alone, 3 failed
    // in the loaded pre-push run).
    app.use((_req, res, next) => {
      res.setHeader('Connection', 'close');
      next();
    });
    app.use((req, _res, next) => {
      Object.defineProperty(req, 'ip', { value: undefined });
      next();
    });
    app.get('/x', limiter as RequestHandler, (_req, res) => res.json({ ok: true }));
    const srv = await new Promise<Server>(r => {
      const x = app.listen(0, () => r(x));
    });
    const res = await realFetch(`http://127.0.0.1:${(srv.address() as AddressInfo).port}/x`);
    expect(res.status).toBe(200);
    expect(res.headers.has('ratelimit-remaining')).toBe(false);
    await new Promise<void>(r => srv.close(() => r()));
  });
});

describe('Ruling DO-BUDGET-2 (v2): only a fresh, request-bound, derived-key signature is trusted', () => {
  const addr = '203.0.113.7';
  const path = '/api/v1/public/store/resolve';
  const HOST = 'shop.ebda.app';
  const v1 = async () => ({
    [CLIENT_IP_HEADER]: addr,
    [SSR_AUTH_HEADER]: await signLegacyV1ClientIp(SECRET, addr),
  });
  // An independent oracle for the v2 wire format (HKDF-SHA256 key, MAC over the bound request), so a bug in the web signer cannot hide.
  const hex = (b: ArrayBuffer) =>
    Array.from(new Uint8Array(b), x => x.toString(16).padStart(2, '0')).join('');
  const v2Message = (p: {
    method: string;
    pathAndQuery: string;
    host: string;
    ip: string;
    ts: number;
  }) => `ebda-ssr-forward.v2\n${p.method}\n${p.pathAndQuery}\n${p.host}\n${p.ip}\n${p.ts}`;
  const v2 = async (
    over: Partial<{ method: string; pathAndQuery: string; host: string; ip: string }> = {},
    now = Date.now()
  ) => {
    const base = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(SECRET),
      'HKDF',
      false,
      ['deriveKey']
    );
    const key = await crypto.subtle.deriveKey(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: new Uint8Array(0),
        info: new TextEncoder().encode('ebda-ssr-forward.v2'),
      },
      base,
      { name: 'HMAC', hash: 'SHA-256', length: 256 },
      false,
      ['sign']
    );
    const msg = v2Message({
      method: 'GET',
      pathAndQuery: path,
      host: HOST,
      ip: addr,
      ...over,
      ts: now,
    });
    return `${now}.${hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(msg)))}`;
  };
  const resolve = async (
    sig: string | null,
    o: { path?: string; method?: string; v1?: boolean; host?: string } = {}
  ) => {
    const h: Record<string, string> = {
      'cf-connecting-ip': WORKER_EGRESS,
      'x-store-domain': o.host ?? HOST,
      ...(o.v1 === false ? { [CLIENT_IP_HEADER]: addr } : await v1()),
    };
    if (sig) h[SSR_V2_HEADER] = sig;
    return resolveClientAddress(apiRequest(o.path ?? path, h, o.method ?? 'GET'), SECRET);
  };
  const trusted = (r: { request: Request }) => r.request.headers.get(TRUSTED_SSR_HEADER) === '1';

  it('trusts a fresh v2 signature and strips every internal header', async () => {
    const r = await resolve(await v2());
    expect(trusted(r)).toBe(true);
    expect(r).toMatchObject({ ip: addr, forwarded: true });
    expect(r.request.headers.has(SSR_V2_HEADER)).toBe(false);
  });

  it('replay: valid at +59 s, rejected at 61 s (past) and for a future-dated stamp', async () => {
    expect(trusted(await resolve(await v2({}, Date.now() - 59_000)))).toBe(true);
    expect(trusted(await resolve(await v2({}, Date.now() - 61_000)))).toBe(false);
    expect(trusted(await resolve(await v2({}, Date.now() + 61_000)))).toBe(false);
  });

  it('a signature for path A does not work on path B, another query, method, store host or address', async () => {
    const sig = await v2();
    expect(trusted(await resolve(sig, { path: '/api/v1/public/products' }))).toBe(false);
    expect(trusted(await resolve(sig, { path: path + '?x=1' }))).toBe(false);
    expect(trusted(await resolve(sig, { method: 'HEAD' }))).toBe(false);
    expect(trusted(await resolve(sig, { host: 'other.ebda.app' }))).toBe(false);
    expect(trusted(await resolve(await v2({ ip: '198.51.100.9' })))).toBe(false);
  });

  it('a v1 header (revalidate secret, no v2) is retired: the address is not forwarded and never trusted', async () => {
    const r = await resolve(null);
    expect(r).toMatchObject({ ip: WORKER_EGRESS, forwarded: false });
    expect(trusted(r)).toBe(false);
  });

  it('a v2 MAC made directly with REVALIDATE_SECRET (no HKDF) is rejected: key separation', async () => {
    const ts = Date.now();
    const key = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(SECRET),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    );
    const msg = v2Message({ method: 'GET', pathAndQuery: path, host: HOST, ip: addr, ts });
    const mac = Array.from(
      new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(msg))),
      b => b.toString(16).padStart(2, '0')
    ).join('');
    expect(trusted(await resolve(`${ts}.${mac}`))).toBe(false);
  });

  it('a typed marker or a v2 header with no valid address / secret / on a write is never trusted', async () => {
    const sig = await v2();
    const typed = await resolveClientAddress(
      apiRequest(path, { 'cf-connecting-ip': '198.51.100.50', [TRUSTED_SSR_HEADER]: '1' }),
      SECRET
    );
    expect(typed.request.headers.has(TRUSTED_SSR_HEADER)).toBe(false);
    expect(trusted(await resolve(sig, { method: 'POST' }))).toBe(false);
    const noSecret = await resolveClientAddress(
      apiRequest(path, {
        'cf-connecting-ip': WORKER_EGRESS,
        'x-store-domain': HOST,
        ...(await v1()),
        [SSR_V2_HEADER]: sig,
      }),
      undefined
    );
    expect(trusted(noSecret)).toBe(false);
  });

  it('a v2 signature made under another secret is not trusted', async () => {
    const sig = await v2();
    const r = await resolveClientAddress(
      apiRequest(path, {
        'cf-connecting-ip': WORKER_EGRESS,
        'x-store-domain': HOST,
        ...(await v1()),
        [SSR_V2_HEADER]: sig,
      }),
      'other-secret'
    );
    expect(trusted(r)).toBe(false);
  });

  describe('Ruling DO-BUDGET-2b: a render with no shopper is charged to its own store', () => {
    // `none` is the signed address of a render with no shopper; the API sees only the egress address and the v2 header.
    const bg = async (
      sig: string | null,
      o: { host?: string; path?: string; method?: string } = {}
    ) => {
      const h: Record<string, string> = {
        'cf-connecting-ip': WORKER_EGRESS,
        'x-store-domain': o.host ?? HOST,
      };
      if (sig) h[SSR_V2_HEADER] = sig;
      return resolveClientAddress(apiRequest(o.path ?? path, h, o.method ?? 'GET'), SECRET);
    };
    const isBg = (r: { request: Request }) => r.request.headers.get(SSR_BACKGROUND_HEADER) === '1';

    it('a fresh signed `none` marker has NO address (never the egress address) and is marked for the per-store bucket, not trusted', async () => {
      const r = await bg(await v2({ ip: 'none' }));
      expect(isBg(r)).toBe(true);
      expect(r).toMatchObject({ ip: null, forwarded: false });
      expect(r.request.headers.get(NO_CLIENT_ADDRESS_HEADER)).toBe('1');
      expect(r.request.headers.has('x-forwarded-for')).toBe(false);
      expect(trusted(r)).toBe(false); // never the exempt/local-budget path
      expect(r.request.headers.has(SSR_V2_HEADER)).toBe(false);
    });

    it("unsigned, wrongly signed or forged no-IP requests do not get the per-store bucket (today's egress fallback)", async () => {
      for (const sig of [
        null,
        'garbage',
        `${Date.now()}.${'0'.repeat(64)}`,
        await v2({ ip: addr }), // a shopper signature is not a `none` signature
      ]) {
        const r = await bg(sig);
        expect(isBg(r)).toBe(false);
        expect(r).toMatchObject({ ip: WORKER_EGRESS, forwarded: false });
      }
      // a typed marker header is stripped, never believed
      const typed = await resolveClientAddress(
        apiRequest(path, { 'cf-connecting-ip': WORKER_EGRESS, [SSR_BACKGROUND_HEADER]: '1' }),
        SECRET
      );
      expect(isBg(typed)).toBe(false);
      expect(typed.ip).toBe(WORKER_EGRESS);
      // v1 `none` (the retired replayable bypass) is not a background marker either
      const v1none = await resolveClientAddress(
        apiRequest(path, {
          'cf-connecting-ip': WORKER_EGRESS,
          [CLIENT_IP_HEADER]: 'none',
          [SSR_AUTH_HEADER]: await signLegacyV1ClientIp(SECRET, 'none'),
        }),
        SECRET
      );
      expect(isBg(v1none)).toBe(false);
    });

    it('is bound to path, method, store host and secret; other requests never get the bucket', async () => {
      const sig = await v2({ ip: 'none' });
      expect(isBg(await bg(sig, { path: '/api/v1/public/products' }))).toBe(false);
      expect(isBg(await bg(sig, { host: 'other.ebda.app' }))).toBe(false);
      expect(isBg(await bg(sig, { method: 'POST' }))).toBe(false);
      expect(
        isBg(
          await resolveClientAddress(
            apiRequest(path, { 'x-store-domain': HOST, [SSR_V2_HEADER]: sig }),
            undefined
          )
        )
      ).toBe(false);
    });

    it('replay: valid at -59 s, rejected at -61 s and for a future stamp', async () => {
      expect(isBg(await bg(await v2({ ip: 'none' }, Date.now() - 59_000)))).toBe(true);
      expect(isBg(await bg(await v2({ ip: 'none' }, Date.now() - 61_000)))).toBe(false);
      expect(isBg(await bg(await v2({ ip: 'none' }, Date.now() + 61_000)))).toBe(false);
    });

    it('the per-store cap limits (never unlimited), per host, and answers 429 with Retry-After', () => {
      const host = `cap-${Math.random()}.ebda.app`;
      let over = 0;
      for (let i = 0; i < SSR_BACKGROUND_PER_STORE_CAP; i++) if (ssrBackgroundOverCap(host)) over++;
      expect(over).toBe(0);
      expect(ssrBackgroundOverCap(host)).toBe(true);
      expect(ssrBackgroundOverCap(`${host}.other`)).toBe(false); // another store is untouched
      const headers: Record<string, string> = {};
      const res = {
        setHeader: (k: string, v: string) => void (headers[k] = v),
        status: (c: number) => ({ json: () => void (headers.status = String(c)) }),
      };
      expect(
        applySsrBackgroundLimit({ headers: { 'x-store-domain': host } } as never, res as never)
      ).toBe(true);
      expect(headers).toMatchObject({ 'Retry-After': '60', status: '429' });
    });
  });

  it('isTrustedSsr is WeakSet membership: a header on the Express request means nothing', () => {
    expect(isTrustedSsr({ headers: { [TRUSTED_SSR_HEADER]: '1' } } as never)).toBe(false);
    const ok = {} as never;
    trustedSsrRequests.add(ok);
    expect(isTrustedSsr(ok)).toBe(true);
  });

  it('isolate-first: a verified shopper is limited like any client. 400/min through SSR hits the cap; the first 60 cost no exact-limiter hit', async () => {
    const app = express();
    app.set('trust proxy', 1);
    app.use((req, _res, next) => {
      if (req.headers['x-test-trusted']) trustedSsrRequests.add(req);
      next();
    });
    app.get(
      '/p',
      (req, res, next) => (ssrWithinLocalBudget(req) ? next() : publicLimiter(req, res, next)),
      (_q, r) => r.json({ ok: 1 })
    );
    const srv: Server = await new Promise(r => {
      const x = app.listen(0, () => r(x));
    });
    const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/p`;
    const scraper = {
      'x-test-trusted': '1',
      'x-forwarded-for': '203.0.113.99',
      Connection: 'close',
    };
    let ok = 0;
    let blocked = 0;
    for (let i = 0; i < 400; i++) {
      const res = await realFetchForTest(url, { headers: scraper });
      if (res.status === 200) ok++;
      else if (res.status === 429) blocked++;
      if (i === 59) expect(res.headers.has('ratelimit-remaining')).toBe(false);
    }
    expect(blocked).toBeGreaterThan(0);
    expect(ok).toBeLessThanOrEqual(60 + 300);
    await new Promise<void>(r => srv.close(() => r()));
  }, 60_000);

  it('an UNtrusted caller never gets the local budget', () => {
    expect(ssrWithinLocalBudget({ ip: '203.0.113.5', headers: {} } as never)).toBe(false);
  });

  it('at the key cap an existing hot key keeps its count (no full clear); expired windows are swept first', () => {
    // a base far past every window the earlier tests opened, so those entries are expired and the clock is ours
    vi.useFakeTimers({ toFake: ['Date'] });
    let now = Date.now() + 3_600_000;
    vi.setSystemTime(now);
    const fake = (ip: string) => {
      const r = { ip, headers: { 'x-store-id': 'cap-store' }, params: {} } as never;
      trustedSsrRequests.add(r);
      return r;
    };
    // the hot shopper: 61 hits = over the 60/min line
    for (let i = 0; i < 61; i++) ssrWithinLocalBudget(fake('198.51.100.1'));
    expect(ssrWithinLocalBudget(fake('198.51.100.1'))).toBe(false);
    // a botnet fills the map well past the cap (one new key per request, plus the shared store key)
    for (let i = 0; i < LOCAL_KEY_CAP + 500; i++) {
      ssrWithinLocalBudget(fake(`10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`));
      if (i % 1000 === 0) ssrWithinLocalBudget(fake('198.51.100.1')); // the scraper keeps going
    }
    expect(ssrWithinLocalBudget(fake('198.51.100.1'))).toBe(false); // still hot, count intact
    // once the window ends everything is cold again (swept, not leaked)
    now += 61_000;
    vi.setSystemTime(now);
    expect(ssrWithinLocalBudget(fake('198.51.100.1'))).toBe(true);
    vi.useRealTimers();
  });
});
