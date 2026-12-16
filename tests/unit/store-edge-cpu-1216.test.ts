// COST-LIMITS-1216 PR-3: storefront caching and hit-path CPU. Each test fails if its behaviour is removed.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  STORE_EDGE_FRESH_S,
  bumpEpochs,
  parseAllowlist,
  resetEpochMemo,
  resetStoreVerdicts,
  serveStoreEdge,
  storeEdgeDecision,
  storeEdgeKey,
  type CacheLike,
  type R2Like,
  type StoreEdgeDeps,
} from '../../apps/web/store-edge-cache';
import { renewNonce, type NonceRenewStats } from '../../apps/web/csp-nonce-renew';
import { edgeStatsCounter } from '../../apps/web/edge-stats';
import { buildStorefrontCsp } from '../../apps/web/src/lib/csp';

const HOST = 'shop-a.ebda.app';
/** A merchant's own domain: the cache key and the cookie rules are the same on every host class. */
const CUSTOM = 'shop.merchant-example.com';
const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BUILD = 'aaaaaaaa-1111-4111-8111-111111111111';
const ALL = parseAllowlist('all');
const req = (url: string, headers: Record<string, string> = {}) =>
  new Request(url, { method: 'GET', headers: { accept: 'text/html', ...headers } });

const consent = (marketing: boolean, ts = '2026-12-16T10:00:00.000Z') =>
  `ebda-cookie-consent=${encodeURIComponent(JSON.stringify({ marketing, v: 1, ts }))}`;
const PH = 'ph_phc_AbCdEf123456_posthog=%7B%22distinct_id%22%3A%22x%22%7D';

describe('key function: which visitors share a cached page', () => {
  const NONE = storeEdgeKey(req(`https://${HOST}/`), ALL);
  const withCookie = (cookie: string, host = HOST) =>
    storeEdgeKey(req(`https://${host}/`, { cookie }), ALL);

  it('a consent-only visitor is cacheable, on a store subdomain AND a custom domain', () => {
    for (const host of [HOST, CUSTOM]) {
      expect(withCookie(consent(false), host)).toMatch(/^https:\/\/.+\?__edge=store&__consent=0$/);
      expect(withCookie(consent(true), host)).toMatch(/&__consent=1$/);
    }
  });
  it('the consent VALUE is part of the key: refused, accepted and none never share a page', () => {
    const keys = new Set([NONE, withCookie(consent(false)), withCookie(consent(true))]);
    expect(keys.size).toBe(3);
  });
  it('the consent timestamp is NOT part of the key (one entry per consent state)', () => {
    expect(withCookie(consent(true, '2026-01-01T00:00:00.000Z'))).toBe(
      withCookie(consent(true, '2026-12-01T00:00:00.000Z'))
    );
  });
  it('the old consent cookie name counts too; the new one wins when both are present', () => {
    expect(withCookie(consent(true).replace('ebda-', 'force-'))).toBe(withCookie(consent(true)));
    expect(withCookie(`${consent(false)}; ${consent(true).replace('ebda-', 'force-')}`)).toBe(
      withCookie(consent(false))
    );
  });
  it('a PostHog cookie never changes the key; consent + PostHog + language together are cacheable', () => {
    expect(withCookie(PH)).toBe(NONE);
    expect(withCookie(`${consent(true)}; ${PH}; ebda-language=ar`)).toBe(
      storeEdgeKey(req(`https://${HOST}/`, { cookie: `${consent(true)}; ebda-language=ar` }), ALL)
    );
  });
  it('a session / auth / cart / draft cookie bypasses, alone or next to a cacheable one', () => {
    for (const c of [
      'token=abc',
      'sid=1',
      'ebda-preview-draft=1',
      `${consent(true)}; sid=1`,
      `${PH}; token=abc`,
      'ebda-language=ar; connect.sid=1',
    ])
      expect(withCookie(c)).toBeNull();
    expect(storeEdgeDecision(req(`https://${HOST}/`, { cookie: 'sid=1' }), ALL).reason).toBe(
      'cookie'
    );
  });
  it('a malformed or duplicated consent cookie bypasses (the page could not be rendered for it)', () => {
    for (const c of [
      'ebda-cookie-consent=1',
      'ebda-cookie-consent=%7B%7D',
      'ebda-cookie-consent=%7Bnot-json',
      `${consent(true)}; ${consent(false)}`,
      'ebda-language=fr',
    ])
      expect(withCookie(c)).toBeNull();
  });
  it('utm_*, fbclid and gclid never change the key, on a prefixed AND an unprefixed path, on every host', () => {
    for (const host of [HOST, CUSTOM])
      for (const path of ['/', '/products', '/ar', '/en/products']) {
        const plain = storeEdgeKey(req(`https://${host}${path}`), ALL);
        expect(plain).not.toBeNull();
        for (const q of ['?utm_source=x&utm_medium=y', '?fbclid=1', '?gclid=2&utm_campaign=z'])
          expect(storeEdgeKey(req(`https://${host}${path}${q}`), ALL)).toBe(plain);
      }
  });
  it('any other query bypasses, even next to a tracking parameter', () => {
    for (const q of ['?page=2', '?sort=price', '?utm_source=x&page=2', '?preview=1', '?q=a'])
      expect(storeEdgeKey(req(`https://${HOST}/products${q}`), ALL)).toBeNull();
    expect(storeEdgeDecision(req(`https://${HOST}/products?page=2`), ALL).reason).toBe('query');
  });
  it('personalised paths still bypass for a consent visitor', () => {
    for (const p of ['/cart', '/checkout', '/account', '/ar/cart'])
      expect(storeEdgeKey(req(`https://${HOST}${p}`, { cookie: consent(true) }), ALL)).toBeNull();
  });
});

describe('what the page is rendered from, and what is stored', () => {
  let cache: Map<string, Response>;
  let r2: Map<string, string>;
  let clock: number;
  let seenCookies: Array<string | null>;
  let seenUrls: string[];
  const waits: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => void waits.push(p) };
  const cacheLike: CacheLike = {
    match: async k => cache.get(k)?.clone(),
    put: async (k, r) => void cache.set(k, r),
  };
  const r2Like: R2Like = {
    get: async k => (r2.has(k) ? { text: async () => r2.get(k)! } : null),
    put: async (k, v) => void r2.set(k, v),
  };
  const deps = (extra: Partial<StoreEdgeDeps> = {}): StoreEdgeDeps => ({
    allow: ALL,
    r2: r2Like,
    cache: cacheLike,
    build: BUILD,
    verdict: async () => ({ ok: true, id: ID }),
    now: () => clock,
    ...extra,
  });
  let page = 'v1';
  const origin = async (r: Request) => {
    seenCookies.push(r.headers.get('cookie'));
    seenUrls.push(r.url);
    // A `/ar|/en` page re-issues its language cookie (stripped from the stored copy); other pages set none.
    const prefixed = /^\/(ar|en)(\/|$)/.test(new URL(r.url).pathname);
    return new Response(page, {
      status: 200,
      headers: {
        'content-type': 'text/html',
        ...(prefixed ? { 'set-cookie': 'ebda-language=ar; Path=/' } : {}),
      },
    });
  };
  const get = async (url: string, headers: Record<string, string> = {}, d = deps()) => {
    const res = await serveStoreEdge(req(url, headers), ctx, origin, d);
    await Promise.all(waits.splice(0));
    return res;
  };
  beforeEach(() => {
    cache = new Map();
    r2 = new Map();
    clock = 10_000_000;
    seenCookies = [];
    seenUrls = [];
    page = 'v1';
    resetStoreVerdicts();
    resetEpochMemo();
  });

  it('a consent visitor is a HIT on the second request and the origin is rendered ONCE', async () => {
    const h = { cookie: `${consent(true)}; ${PH}` };
    expect((await get(`https://${HOST}/`, h)).headers.get('x-store-edge')).toBe('MISS');
    expect((await get(`https://${HOST}/`, h)).headers.get('x-store-edge')).toBe('HIT');
    expect(seenCookies).toHaveLength(1);
  });
  it('the render sees a CANONICAL cookie: no PostHog id, no consent timestamp, no other cookie', async () => {
    await get(`https://${HOST}/`, { cookie: `${consent(true)}; ${PH}; ebda-language=ar` });
    expect(seenCookies[0]).toMatch(/^ebda-language=ar; ebda-cookie-consent=/);
    expect(seenCookies[0]).not.toContain('ph_');
    expect(seenCookies[0]).not.toContain('2026-12-16');
    expect(decodeURIComponent(seenCookies[0]!)).toContain('"marketing":true');
  });
  it('a no-consent visitor and an accepted one never share a stored page', async () => {
    await get(`https://${HOST}/`);
    page = 'v-consented';
    const accepted = await get(`https://${HOST}/`, { cookie: consent(true) });
    expect(accepted.headers.get('x-store-edge')).toBe('MISS');
    expect(await accepted.text()).toBe('v-consented');
    const none = await get(`https://${HOST}/`);
    expect(none.headers.get('x-store-edge')).toBe('HIT');
    expect(await none.text()).toBe('v1');
  });
  it('the render request drops the tracking parameters (utm shares the entry of the clean URL)', async () => {
    await get(`https://${HOST}/products?utm_source=a&fbclid=1`);
    expect(seenUrls[0]).toBe(`https://${HOST}/products`);
    expect((await get(`https://${HOST}/products?gclid=2`)).headers.get('x-store-edge')).toBe('HIT');
  });
  it('the stored copy never carries a Set-Cookie', async () => {
    await get(`https://${HOST}/ar`, { cookie: consent(true) });
    expect(cache.size).toBe(1);
    for (const stored of cache.values()) expect(stored.headers.get('set-cookie')).toBeNull();
  });

  it('fresh for 300 s: a copy 299 s old is a HIT with no refresh, one past 300 s is STALE and refreshes once', async () => {
    expect(STORE_EDGE_FRESH_S).toBe(300);
    await get(`https://${HOST}/`);
    clock += 299_000;
    expect((await get(`https://${HOST}/`)).headers.get('x-store-edge')).toBe('HIT');
    expect(seenCookies).toHaveLength(1);
    clock += 2_000;
    expect((await get(`https://${HOST}/`)).headers.get('x-store-edge')).toBe('STALE');
    expect(seenCookies).toHaveLength(2);
  });

  it('a stale entry whose epoch moved is NOT served: the page is rendered again', async () => {
    await get(`https://${HOST}/`);
    clock += 400_000; // past fresh, still inside the 6 h outer bound
    await bumpEpochs(r2Like, [`products:${ID}`], clock - 1_000);
    resetEpochMemo();
    page = 'v2-after-price-change';
    const res = await get(`https://${HOST}/`);
    expect(res.headers.get('x-store-edge')).toBe('MISS');
    expect(await res.text()).toBe('v2-after-price-change');
  });
  it('a fresh entry whose epoch moved is NOT served either (purge-on-write is unchanged by the longer TTL)', async () => {
    await get(`https://${HOST}/`);
    clock += 10_000;
    await bumpEpochs(r2Like, [`products:${ID}`], clock - 1_000);
    resetEpochMemo();
    page = 'v2';
    const res = await get(`https://${HOST}/`);
    expect(res.headers.get('x-store-edge')).toBe('MISS');
    expect(await res.text()).toBe('v2');
  });

  describe('bearer links and pages that say they are private are never stored (review of #1510)', () => {
    const NEXT_DEFAULT = 'private, no-cache, no-store, max-age=0, must-revalidate';
    /** An origin whose page and Cache-Control follow `state` (the order status moves; nothing purges). */
    const statusOrigin = (cc: string, status: { v: string }) => async (r: Request) => {
      seenUrls.push(r.url);
      return new Response(`order is ${status.v}`, {
        status: 200,
        headers: { 'content-type': 'text/html', 'cache-control': cc },
      });
    };
    const getVia = async (
      o: (r: Request) => Promise<Response>,
      url: string,
      headers: Record<string, string> = {}
    ) => {
      const res = await serveStoreEdge(req(url, headers), ctx, o, deps());
      await Promise.all(waits.splice(0));
      return { res, body: await res.text() };
    };

    it('/o/<token> is a bypass with a consent cookie, with no cookie, with a language prefix, and every status change shows at once', async () => {
      const status = { v: 'pending' };
      const o = statusOrigin('private, no-store', status);
      for (const [url, headers] of [
        [`https://${HOST}/o/abc123`, { cookie: consent(true) }],
        [`https://${HOST}/o/abc123`, {}],
        [`https://${HOST}/ar/o/abc123`, {}],
        [`https://${HOST}/en/o/abc123`, { cookie: consent(false) }],
        [`https://${CUSTOM}/o/abc123`, { cookie: consent(true) }],
      ] as Array<[string, Record<string, string>]>) {
        expect(storeEdgeKey(req(url, headers), ALL), url).toBeNull();
        status.v = 'pending';
        expect((await getVia(o, url, headers)).body).toBe('order is pending');
        status.v = 'shipped'; // updateStatus moves no epoch
        const second = await getVia(o, url, headers);
        expect(second.body, url).toBe('order is shipped');
        expect(second.res.headers.get('x-store-edge'), url).toBeNull(); // never served from the layer
      }
      expect(cache.size).toBe(0);
      expect(storeEdgeDecision(req(`https://${HOST}/o/abc123`), ALL).reason).toBe('path');
    });

    it('every other bearer, order, return, invoice, payment and credential root bypasses too', () => {
      for (const root of [
        'order',
        'orders',
        'track',
        'invoice',
        'invoices',
        'pay',
        'payment',
        'payments',
        'return',
        'account',
        'auth',
        'login',
        'register',
        'verify-email',
        'reset-password',
        'forgot-password',
        'checkout',
        'cart',
        'review',
        'q',
        'unsubscribe',
        'sms-unsubscribe',
      ])
        for (const prefix of ['', '/ar', '/en']) {
          const url = `https://${HOST}${prefix}/${root}/some-token`;
          expect(storeEdgeKey(req(url), ALL), url).toBeNull();
          expect(storeEdgeKey(req(url, { cookie: consent(true) }), ALL), url).toBeNull();
        }
      // the public pages still cache
      for (const ok of ['/', '/products', '/returns', '/about', '/privacy', '/ar/blog/winter'])
        expect(storeEdgeKey(req(`https://${HOST}${ok}`), ALL), ok).not.toBeNull();
    });

    it('a response with `private, no-store` (or just no-store, or private) is never stored, on any path', async () => {
      for (const cc of ['private, no-store', 'no-store', 'private', 'PRIVATE, No-Store']) {
        cache.clear();
        const o = statusOrigin(cc, { v: 'x' });
        const first = await getVia(o, `https://${HOST}/products/abaya`);
        expect(first.res.headers.get('x-store-edge'), cc).toBeNull();
        expect(cache.size, cc).toBe(0);
        const second = await getVia(o, `https://${HOST}/products/abaya`);
        expect(second.res.headers.get('x-store-edge'), cc).toBeNull();
        expect(seenUrls.length).toBeGreaterThan(1);
      }
    });

    it("Next's own dynamic Cache-Control (every storefront page) and a public one are still stored", async () => {
      for (const cc of [NEXT_DEFAULT, 'public, max-age=60', '']) {
        cache.clear();
        const o = statusOrigin(cc, { v: 'x' });
        expect(
          (await getVia(o, `https://${HOST}/products/abaya`)).res.headers.get('x-store-edge'),
          cc
        ).toBe('MISS');
        expect(cache.size, cc).toBe(1);
        expect(
          (await getVia(o, `https://${HOST}/products/abaya`)).res.headers.get('x-store-edge'),
          cc
        ).toBe('HIT');
      }
    });
  });

  it('counts every outcome with its bypass reason', async () => {
    const seen: Array<[string, string]> = [];
    const d = deps({ count: (s, r) => void seen.push([s, r]) });
    await get(`https://${HOST}/`, {}, d); // MISS
    await get(`https://${HOST}/`, {}, d); // HIT
    clock += 400_000;
    await get(`https://${HOST}/`, {}, d); // STALE
    await get(`https://${HOST}/products?page=2`, {}, d); // BYPASS query
    await get(`https://${HOST}/`, { cookie: 'sid=1' }, d); // BYPASS cookie
    await get(`https://${HOST}/cart`, {}, d); // BYPASS path
    expect(seen).toEqual([
      ['MISS', ''],
      ['HIT', ''],
      ['STALE', ''],
      ['BYPASS', 'query'],
      ['BYPASS', 'cookie'],
      ['BYPASS', 'path'],
    ]);
  });
  it('a throwing counter never costs a page', async () => {
    const d = deps({
      count: () => {
        throw new Error('analytics down');
      },
    });
    expect((await get(`https://${HOST}/`, {}, d)).status).toBe(200);
  });
});

describe('edge-stats counter', () => {
  it('writes one weighted point per sampled outcome and none when unbound', () => {
    const points: unknown[] = [];
    const count = edgeStatsCounter({ writeDataPoint: p => void points.push(p) }, () => 0)!;
    count('BYPASS', 'cookie');
    expect(points).toEqual([{ indexes: ['BYPASS'], blobs: ['BYPASS', 'cookie'], doubles: [10] }]);
    const skipped = edgeStatsCounter({ writeDataPoint: p => void points.push(p) }, () => 0.5)!;
    skipped('HIT', '');
    expect(points).toHaveLength(1);
    expect(edgeStatsCounter(undefined)).toBeUndefined();
  });
});

describe('renewNonce on a large page', () => {
  const OLD = 'AAAAAAAAAAAAAAAAAAAAAA==';
  const FRESH = 'BBBBBBBBBBBBBBBBBBBBBB==';
  const row = (i: number) =>
    `<div class="p"><script nonce="${OLD}">x(${i})</script><p>منتج ${i} € café</p></div>`;
  const body = Array.from({ length: 2000 }, (_, i) => row(i)).join('');
  const bytes = new TextEncoder().encode(body);
  const chunked = (size: number) =>
    new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < bytes.length; i += size) c.enqueue(bytes.slice(i, i + size));
        c.close();
      },
    });
  const resOf = (size: number) =>
    new Response(chunked(size), {
      headers: { 'content-security-policy': buildStorefrontCsp(OLD) },
    });

  it('is a ~200 KB fixture', () => {
    expect(bytes.length).toBeGreaterThan(190_000);
  });
  it('replaces every nonce and nothing else, whatever the chunk size (incl. a split inside the nonce)', async () => {
    for (const size of [7, 1000, 16_384, 65_536, bytes.length]) {
      const out = renewNonce(resOf(size), FRESH);
      expect(await out.text()).toBe(body.split(OLD).join(FRESH));
      expect(out.headers.get('content-security-policy')).toBe(buildStorefrontCsp(FRESH));
    }
  });
  it('touches about one pass of the bytes: copied and scanned stay under 1.05x the body', async () => {
    const stats: NonceRenewStats = { scanned: 0, copied: 0 };
    const out = renewNonce(resOf(16_384), FRESH, stats);
    await out.text();
    expect(stats.copied).toBeLessThan(bytes.length * 1.05);
    expect(stats.scanned).toBeLessThan(bytes.length * 1.05);
    expect(stats.scanned).toBeGreaterThanOrEqual(bytes.length);
  });
  it('never decodes or re-encodes the page text', async () => {
    const real = globalThis.TextDecoder;
    const decoded = vi.fn();
    globalThis.TextDecoder = class extends real {
      constructor(...a: ConstructorParameters<typeof real>) {
        super(...a);
        decoded();
      }
    } as typeof TextDecoder;
    try {
      await renewNonce(resOf(16_384), FRESH).text();
    } finally {
      globalThis.TextDecoder = real;
    }
    expect(decoded).not.toHaveBeenCalled();
  });
  it('never writes into the chunks it was given (they may be shared with the stored copy)', async () => {
    const original = bytes.slice();
    const shared = new Response(
      new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(bytes);
          c.close();
        },
      }),
      { headers: { 'content-security-policy': buildStorefrontCsp(OLD) } }
    );
    await renewNonce(shared, FRESH).text();
    expect(bytes).toEqual(original);
  });
});
