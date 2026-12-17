import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A product feed whose API read never answers is "temporarily unavailable" (503 + Retry-After, nothing cached), never
 * an empty or plain feed built without the store's links and language. Both feed routes, at both reads (the store
 * resolve and the feed itself); llms.txt must not turn a missed resolve into the generic platform index.
 */
vi.mock('next/headers', () => ({
  headers: async () => new Headers({ 'x-store-domain': 'shop.example', host: 'shop.example' }),
}));

import { GET as getProductsJson } from '../../apps/web/src/app/feeds/products.json/route';
import { serveCatalogueFeed } from '../../apps/web/src/lib/catalogue-feed-route';
import { GET as getLlms } from '../../apps/web/src/app/llms.txt/route';

const hang = () => new Promise<Response>(() => {});

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('feeds answer 503 when the API does not answer in time', () => {
  it('products.json: the store resolve hangs', async () => {
    vi.stubGlobal('fetch', vi.fn(hang));
    const p = getProductsJson();
    await vi.advanceTimersByTimeAsync(8_000);
    const res = await p;
    expect(res.status).toBe(503);
    expect(res.headers.get('Retry-After')).toBe('60');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });

  it('products.json: the resolve answers, the feed hangs', async () => {
    const resolve = new Response(JSON.stringify({ data: { store: { id: 's1', slug: 'shop' } } }));
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        String(url).includes('/store/resolve') ? Promise.resolve(resolve) : hang()
      )
    );
    const p = getProductsJson();
    await vi.advanceTimersByTimeAsync(8_000);
    expect((await p).status).toBe(503);
  });

  it('catalogue feed (google/meta): the store resolve hangs', async () => {
    vi.stubGlobal('fetch', vi.fn(hang));
    const p = serveCatalogueFeed(
      'google.xml',
      new Request('https://shop.example/feeds/google.xml')
    );
    await vi.advanceTimersByTimeAsync(8_000);
    const res = await p;
    expect(res.status).toBe(503);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });
});

describe('llms.txt does not turn a hung store lookup into the generic platform index', () => {
  it('rejects (5xx) instead of answering as if no store matched', async () => {
    vi.stubGlobal('fetch', vi.fn(hang));
    const settled = getLlms().then(
      r => ({ r }),
      e => ({ e })
    );
    await vi.advanceTimersByTimeAsync(8_000);
    const out = (await settled) as { r?: Response; e?: unknown };
    // Either the route throws (Next answers 500) or it answers a 5xx itself: never a 200 platform index.
    if (out.r) expect(out.r.status).toBeGreaterThanOrEqual(500);
    else expect(out.e).toBeDefined();
  });
});
