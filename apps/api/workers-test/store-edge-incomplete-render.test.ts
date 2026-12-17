// Ruling RENDER-COMPLETE-1, on workerd: a storefront page that fell back (a read missed its deadline) is served to the visitor
// but never stored by the edge cache, and never replaces a good stored copy. The page STREAMS: its head is sent before the
// slow read gives up, so the signal cannot be a response header.
import { beforeEach, describe, expect, it } from 'vitest';
import { serveStoreEdge, parseAllowlist, type StoreEdgeDeps } from '../../web/store-edge-cache';
import { trackRender } from '../../web/render-completeness';
import { fetchWithDeadline, nullUnlessDeadline } from '../../web/src/lib/fetch-deadline';

const HOST = 'shop-a.ebda.app';
const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BUILD = 'aaaaaaaa-1111-4111-8111-111111111111';

class MapCache {
  readonly m = new Map<string, Response>();
  async match(k: string) {
    return this.m.get(k)?.clone();
  }
  async put(k: string, r: Response) {
    this.m.set(k, r);
  }
}
class MapR2 {
  readonly m = new Map<string, string>();
  async get(k: string) {
    const v = this.m.get(k);
    return v === undefined ? null : { text: async () => v };
  }
  async put(k: string, v: string) {
    this.m.set(k, v);
  }
}

let clock: number;
let cache: MapCache;
let r2: MapR2;
let designReadIsSlow: boolean;
let headSentBeforeFallback: boolean;
const waits: Promise<unknown>[] = [];
const ctx = { waitUntil: (p: Promise<unknown>) => void waits.push(p) };
const realFetch = globalThis.fetch;

const deps = (): StoreEdgeDeps => ({
  allow: parseAllowlist(HOST),
  r2: r2 as never,
  cache: cache as never,
  build: BUILD,
  verdict: async () => ({ ok: true, id: ID }),
  now: () => clock,
});

/** A streamed page: the head leaves at once, the design read comes later and may fall back after a deadline. */
const origin = (): Promise<Response> =>
  trackRender(async () => {
    const enc = new TextEncoder();
    let release: () => void = () => {};
    const headOut = new Promise<void>(r => (release = r));
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(enc.encode('<html><body>head;'));
        release();
        const design = await fetchWithDeadline('/public/design', { deadlineMs: 25 })
          .then(r => r.text())
          .catch(nullUnlessDeadline)
          .catch(() => null);
        controller.enqueue(enc.encode(design === null ? 'DEFAULT-DESIGN' : design));
        controller.enqueue(enc.encode('</body></html>'));
        controller.close();
      },
    });
    const res = new Response(stream, {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });
    await headOut;
    headSentBeforeFallback = true;
    return res;
  });

async function get() {
  const res = await serveStoreEdge(
    new Request(`https://${HOST}/`, { headers: { accept: 'text/html' } }),
    ctx,
    origin,
    deps()
  );
  const body = await res.text();
  await Promise.all(waits.splice(0));
  return { state: res.headers.get('x-store-edge'), body };
}

beforeEach(() => {
  clock = 10_000_000;
  cache = new MapCache();
  r2 = new MapR2();
  designReadIsSlow = true;
  headSentBeforeFallback = false;
  waits.length = 0;
  globalThis.fetch = (async () => {
    if (designReadIsSlow) await new Promise(r => setTimeout(r, 200));
    return new Response('REAL-DESIGN');
  }) as typeof fetch;
  return () => {
    globalThis.fetch = realFetch;
  };
});

describe('a page that fell back is never stored (streaming)', () => {
  it('slow design read: the visitor gets the page, nothing is stored, the next fast render is stored', async () => {
    const slow = await get();
    expect(slow.body).toContain('DEFAULT-DESIGN');
    expect(headSentBeforeFallback).toBe(true);
    expect(cache.m.size).toBe(0);

    designReadIsSlow = false;
    const fast = await get();
    expect(fast.state).toBe('MISS');
    expect(fast.body).toContain('REAL-DESIGN');
    expect(cache.m.size).toBe(1);
    expect((await get()).state).toBe('HIT');
  });

  it('a good stored copy is served and kept while a degraded refresh runs', async () => {
    designReadIsSlow = false;
    await get();
    expect(cache.m.size).toBe(1);

    clock += 400_000; // past the fresh window: the stored copy is served as STALE and one request refreshes it
    designReadIsSlow = true;
    const stale = await get();
    expect(stale.state).toBe('STALE');
    expect(stale.body).toContain('REAL-DESIGN');

    // the refresh took the fallback: the stored copy is still the good one
    const again = await get();
    expect(again.state).toBe('STALE');
    expect(again.body).toContain('REAL-DESIGN');
    expect(again.body).not.toContain('DEFAULT-DESIGN');
  });
});
