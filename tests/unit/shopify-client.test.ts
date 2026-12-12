import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  safeFetchBounded,
  setHostResolver,
  FetchLimitError,
} from '../../apps/api/src/lib/safe-fetch';
import {
  fetchCollectionsPage,
  fetchPagesPage,
  fetchProductsPage,
  fetchShopMeta,
  normalizeShopifyOrigin,
  urls,
} from '../../apps/api/src/lib/shopify/client';

const PUBLIC = [{ address: '93.184.216.34' }];
let prevResolver: ReturnType<typeof setHostResolver>;
let calls: Array<{ url: string; init?: RequestInit }>;
let responder: (url: string) => Response;

beforeEach(() => {
  prevResolver = setHostResolver(async host =>
    host.startsWith('internal') ? [{ address: '10.0.0.7' }] : PUBLIC
  );
  calls = [];
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return responder(String(input));
  });
});
afterEach(() => {
  setHostResolver(prevResolver);
  vi.unstubAllGlobals();
});

const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json; charset=utf-8' },
    ...init,
  });

describe('safeFetchBounded', () => {
  it('counts decoded bytes while streaming (no Content-Length to trust) and stops at the cap', async () => {
    let pulled = 0;
    responder = () =>
      new Response(
        new ReadableStream({
          pull(c) {
            pulled++;
            c.enqueue(new Uint8Array(1024));
            if (pulled > 1000) c.close();
          },
        }),
        { headers: { 'content-type': 'application/json' } }
      );
    await expect(
      safeFetchBounded('https://shop.example/x.json', { maxBytes: 4096 })
    ).rejects.toMatchObject({ code: 'BODY_TOO_LARGE' });
    expect(pulled).toBeLessThan(10); // the stream was cancelled, not drained
  });

  it('one deadline covers the BODY: a server dripping one byte at a time is cut off (even if fetch ignores the signal)', async () => {
    let drips = 0;
    let cancelled = false;
    responder = () =>
      new Response(
        new ReadableStream({
          async pull(c) {
            await new Promise(r => setTimeout(r, 40));
            drips++;
            c.enqueue(new Uint8Array(1));
          },
          cancel() {
            cancelled = true;
          },
        }),
        { headers: { 'content-type': 'application/json' } }
      );
    const t0 = Date.now();
    await expect(
      safeFetchBounded('https://shop.example/slow', { maxBytes: 1000, timeoutMs: 200 })
    ).rejects.toMatchObject({
      code: 'TIMEOUT',
    });
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(drips).toBeLessThan(12);
    expect(cancelled).toBe(true);
  });

  it('a hung header phase times out with the same typed error', async () => {
    responder = () => new Response(null);
    vi.stubGlobal(
      'fetch',
      (_u: string, init?: RequestInit) =>
        new Promise((_res, rej) =>
          init?.signal?.addEventListener('abort', () =>
            rej(new DOMException('aborted', 'AbortError'))
          )
        )
    );
    await expect(
      safeFetchBounded('https://shop.example/hang', { maxBytes: 1000, timeoutMs: 100 })
    ).rejects.toMatchObject({ code: 'TIMEOUT' });
  });

  it('rejects a wrong content type and accepts the right one', async () => {
    responder = () => new Response('<html>', { headers: { 'content-type': 'text/html' } });
    await expect(
      safeFetchBounded('https://shop.example/x', {
        maxBytes: 100,
        contentTypes: ['application/json'],
      })
    ).rejects.toBeInstanceOf(FetchLimitError);
    responder = () => json({ ok: 1 });
    const r = await safeFetchBounded('https://shop.example/x', {
      maxBytes: 100,
      contentTypes: ['application/json'],
    });
    expect(new TextDecoder().decode(r.body)).toBe('{"ok":1}');
  });

  it('is https-only on every hop: an http URL, and an https URL redirecting to http, are refused', async () => {
    await expect(safeFetchBounded('http://shop.example/x', { maxBytes: 100 })).rejects.toThrow(
      /SSRF_BLOCKED: disallowed protocol/
    );
    responder = () =>
      new Response(null, { status: 301, headers: { location: 'http://shop.example/y' } });
    await expect(safeFetchBounded('https://shop.example/x', { maxBytes: 100 })).rejects.toThrow(
      /SSRF_BLOCKED: disallowed protocol/
    );
  });

  it('refuses a redirect to a private host and a host that resolves privately', async () => {
    responder = () =>
      new Response(null, { status: 302, headers: { location: 'https://internal.example/admin' } });
    await expect(safeFetchBounded('https://shop.example/x', { maxBytes: 100 })).rejects.toThrow(
      /SSRF_BLOCKED/
    );
    await expect(safeFetchBounded('https://internal.example/x', { maxBytes: 100 })).rejects.toThrow(
      /SSRF_BLOCKED/
    );
    await expect(
      safeFetchBounded('https://169.254.169.254/latest', { maxBytes: 100 })
    ).rejects.toThrow(/SSRF_BLOCKED/);
  });

  it('never sends cookies or Authorization', async () => {
    responder = () => json({});
    await safeFetchBounded(
      'https://shop.example/x',
      { maxBytes: 100 },
      { headers: { authorization: 'Bearer x', cookie: 'a=b', 'x-keep': '1' } }
    );
    const h = new Headers(calls[0].init?.headers);
    expect([h.get('authorization'), h.get('cookie'), h.get('x-keep')]).toEqual([null, null, '1']);
    expect(calls[0].init?.credentials).toBe('omit');
  });

  it('the existing http(s) callers are unchanged: plain safeFetch still allows http', async () => {
    const { assertPublicHttpUrl } = await import('../../apps/api/src/lib/safe-fetch');
    await expect(assertPublicHttpUrl('http://shop.example/x')).resolves.toBeInstanceOf(URL);
    await expect(assertPublicHttpUrl('http://shop.example/x', { httpsOnly: true })).rejects.toThrow(
      /disallowed protocol/
    );
  });
});

describe('normalizeShopifyOrigin', () => {
  it.each([
    ['shop.example', 'https://shop.example'],
    ['https://Shop.Example/products/x?y=1#z', 'https://shop.example'],
    ['  https://shop.example:443/  ', 'https://shop.example'],
  ])('accepts %s', (input, origin) => {
    expect(normalizeShopifyOrigin(input)).toMatchObject({ ok: true, data: { origin } });
  });
  it.each([
    ['', 'INVALID_URL'],
    ['http://shop.example', 'INVALID_URL'],
    ['ftp://shop.example', 'INVALID_URL'],
    ['https://u:p@shop.example', 'INVALID_URL'],
    ['https://shop.example:8443', 'INVALID_URL'],
    ['https://127.0.0.1', 'INVALID_URL'],
    ['https://localhost', 'INVALID_URL'],
    ['https://[::1]/', 'INVALID_URL'],
    ['https://ebda.app', 'SELF_HOST'],
    ['https://api.ebda.app/x', 'SELF_HOST'],
    ['https://anything.myebda.com', 'SELF_HOST'],
  ])('refuses %s as %s', (input, code) => {
    expect(normalizeShopifyOrigin(input)).toMatchObject({ ok: false, code });
  });
});

describe('Shopify client over the bounded fetch', () => {
  const O = 'https://shop.example';

  it('reads the shop identity; an unknown currency stays null', async () => {
    responder = () =>
      json({
        id: 11044168,
        name: 'Shop',
        currency: 'usd',
        myshopify_domain: 's.myshopify.com',
        published_products_count: 322,
      });
    expect(await fetchShopMeta(O)).toEqual({
      ok: true,
      data: {
        shopId: '11044168',
        name: 'Shop',
        myshopifyDomain: 's.myshopify.com',
        currency: 'USD',
        productCount: 322,
        country: null,
      },
    });
    responder = () => json({ id: 1, name: 'Shop' });
    expect(await fetchShopMeta(O)).toMatchObject({ ok: true, data: { currency: null } });
  });

  it('parses a products page per item: one bad product is an invalid entry, not a failed page', async () => {
    const good = {
      id: 1,
      title: 'A',
      handle: 'a',
      variants: [{ id: 1, price: '1.00' }],
      options: [],
      images: [],
    };
    responder = () =>
      json({ products: [good, { id: 2, title: 'B', handle: 'b', variants: [] }, 'junk'] });
    const r = await fetchProductsPage(O, 1);
    expect(r.ok && r.data.items.map(i => i.id)).toEqual(['1']);
    expect(r.ok && r.data.invalid.map(i => i.id)).toEqual(['2', null]);
    expect(r.ok && r.data.rawCount).toBe(3);
    expect(calls[0].url).toBe(urls.products(O, 1));
    expect(new Headers(calls[0].init?.headers).get('user-agent')).toMatch(/^EbdaStoreImporter\/1/);
  });

  it('reads at most 250 entries of a page, and refuses ids that are not short digit strings', async () => {
    const item = (id: number | string) => ({
      id,
      title: 'A',
      handle: 'a',
      variants: [{ id: 1, price: '1.00' }],
      options: [],
      images: [],
    });
    responder = () => json({ products: Array.from({ length: 300 }, (_, i) => item(i + 1)) });
    const r = await fetchProductsPage(O, 1);
    expect(r.ok && r.data.items).toHaveLength(250);
    expect(r.ok && r.data.rawCount).toBe(300); // the page is not empty: pagination goes on
    responder = () => json({ products: [item('9'.repeat(30)), item(2 ** 60), item('12ab')] });
    const bad = await fetchProductsPage(O, 1);
    expect(bad.ok && bad.data.items).toHaveLength(0);
    expect(bad.ok && bad.data.invalid).toHaveLength(3);
  });

  it('an empty page ends pagination', async () => {
    responder = () => json({ products: [] });
    expect(await fetchProductsPage(O, 9)).toMatchObject({
      ok: true,
      data: { rawCount: 0, items: [] },
    });
  });

  it('collections and pages use their own keys', async () => {
    responder = () =>
      json({ collections: [{ id: 1, title: 'C', handle: 'c', products_count: 2 }] });
    expect(await fetchCollectionsPage(O, 1)).toMatchObject({
      ok: true,
      data: { items: [{ handle: 'c' }] },
    });
    responder = () => json({ pages: [{ id: 3, title: 'P', handle: 'p', body_html: '<p>x</p>' }] });
    expect(await fetchPagesPage(O, 1)).toMatchObject({
      ok: true,
      data: { items: [{ handle: 'p' }] },
    });
    responder = () => json({ nope: [] });
    expect(await fetchPagesPage(O, 1)).toMatchObject({ ok: false, code: 'NOT_SHOPIFY' });
  });

  it.each([
    [
      () => new Response('nf', { status: 404, headers: { 'content-type': 'text/html' } }),
      'NOT_FOUND',
    ],
    [() => json({}, { status: 403 }), 'BLOCKED'],
    [() => json({}, { status: 503 }), 'SOURCE_ERROR'],
    [() => new Response('<html>', { headers: { 'content-type': 'text/html' } }), 'NOT_SHOPIFY'],
    [
      () => new Response('{bad', { headers: { 'content-type': 'application/json' } }),
      'NOT_SHOPIFY',
    ],
  ])('maps a failing answer to a typed code (%#)', async (make, code) => {
    responder = make as () => Response;
    expect(await fetchProductsPage(O, 1)).toMatchObject({ ok: false, code });
  });

  it('429 carries a bounded Retry-After; no retry happens in the client', async () => {
    responder = () => json({}, { status: 429, headers: { 'retry-after': '99999' } });
    expect(await fetchProductsPage(O, 1)).toMatchObject({
      ok: false,
      code: 'RATE_LIMITED',
      retryAfterSec: 600,
    });
    expect(calls).toHaveLength(1);
  });

  it('a redirect into /password is PASSWORD_PROTECTED', async () => {
    responder = u =>
      u.endsWith('/password')
        ? Object.defineProperty(
            new Response('<html>', { headers: { 'content-type': 'text/html' } }),
            'url',
            { value: u }
          )
        : new Response(null, { status: 302, headers: { location: `${O}/password` } });
    expect(await fetchProductsPage(O, 1)).toMatchObject({ ok: false, code: 'PASSWORD_PROTECTED' });
  });

  it('SSRF and oversize come back as codes, never thrown', async () => {
    responder = () => json({});
    expect(await fetchProductsPage('https://internal.example', 1)).toMatchObject({
      ok: false,
      code: 'SSRF_BLOCKED',
    });
    responder = () =>
      new Response('x'.repeat(9 * 1024 * 1024), {
        headers: { 'content-type': 'application/json' },
      });
    expect(await fetchProductsPage(O, 1)).toMatchObject({ ok: false, code: 'BODY_TOO_LARGE' });
  });
});
