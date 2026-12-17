// The Worker's own store lookup (storeVerdict, isDemoStoreHost) has a deadline: a lookup that never answers must release the
// finished page, the "/" language redirect and the demo path, not hold them for ever (review of #1529, finding 1).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  parseAllowlist,
  resetEpochMemo,
  resetStoreVerdicts,
  serveStoreEdge,
  storeVerdict,
  type CacheLike,
  type R2Like,
  type StoreEdgeDeps,
} from '../../apps/web/store-edge-cache';
import { isDemoStoreHost, resetDemoVerdicts, serveDemoEdge } from '../../apps/web/demo-edge-cache';
import { edgeLocaleRedirect } from '../../apps/web/locale-redirect-edge';

const HOST = 'shop-a.ebda.app';
const BUILD = 'aaaaaaaa-1111-4111-8111-111111111111';
const hangs = (() => new Promise<Response>(() => {})) as unknown as typeof fetch;

class MapCache implements CacheLike {
  readonly m = new Map<string, Response>();
  async match(k: string) {
    return this.m.get(k)?.clone();
  }
  async put(k: string, r: Response) {
    this.m.set(k, r);
  }
}
const r2: R2Like = { get: async () => null, put: async () => {} };
const page = () =>
  new Response('<html>page</html>', { headers: { 'content-type': 'text/html; charset=utf-8' } });

beforeEach(() => {
  vi.useFakeTimers();
  resetStoreVerdicts();
  resetDemoVerdicts();
  resetEpochMemo();
});
afterEach(() => vi.useRealTimers());

/** Resolves to the value, or to 'held' when it is still waiting after `ms` of fake time. */
async function within<T>(work: Promise<T>, ms: number): Promise<T | 'held'> {
  let out: T | 'held' = 'held';
  void work.then(v => (out = v));
  await vi.advanceTimersByTimeAsync(ms);
  return out;
}

describe('a store lookup that never answers', () => {
  it('releases the finished page through the real serveStoreEdge (fail closed: served, not stored)', async () => {
    const cache = new MapCache();
    const deps: StoreEdgeDeps = {
      allow: parseAllowlist(HOST),
      r2,
      cache,
      build: BUILD,
      verdict: host => storeVerdict(host, 'https://api.test', hangs),
      now: Date.now,
    };
    const waits: Promise<unknown>[] = [];
    const res = await within(
      serveStoreEdge(
        new Request(`https://${HOST}/`, { headers: { accept: 'text/html' } }),
        { waitUntil: p => void waits.push(p) },
        async () => page(),
        deps
      ),
      4_000
    );
    expect(res).not.toBe('held');
    expect(await (res as Response).text()).toContain('page');
    await Promise.all(waits);
    expect(cache.m.size).toBe(0);
  });

  it('releases the "/" language redirect (edgeLocaleRedirect), which waits for the verdict before any render', async () => {
    const env = { STOREFRONT_LOCALE_PATHS: 'true', STOREFRONT_LOCALE_PATHS_STORES: 'all' };
    const out = await within(
      edgeLocaleRedirect(
        new Request(`https://${HOST}/`, { headers: { accept: 'text/html' } }),
        env,
        async host => {
          const v = await storeVerdict(host, 'https://api.test', hangs);
          return v.ok ? (v.defaultLanguage ?? null) : null;
        }
      ),
      4_000
    );
    expect(out).not.toBe('held');
  });

  it('releases the demo path (isDemoStoreHost, then the page), failing closed', async () => {
    expect(await within(isDemoStoreHost('demo.ebda.app', 'https://api.test', hangs), 4_000)).toBe(
      false
    );
    const cache = {
      m: new Map<string, Response>(),
      match: async () => undefined,
      put: async () => {},
    };
    const res = await within(
      serveDemoEdge(
        new Request('https://storedemo.ebda.app/', { headers: { accept: 'text/html' } }),
        { waitUntil: () => {} },
        async () => page(),
        host => isDemoStoreHost(host, 'https://api.test', hangs),
        BUILD,
        cache as never
      ),
      4_000
    );
    expect(res).not.toBe('held');
  });

  it('remembers a MISSED deadline for seconds, not a minute (a cold API is slow, not "not a store")', async () => {
    const slowThenFine = vi
      .fn()
      .mockImplementationOnce(() => new Promise<Response>(() => {}))
      .mockImplementation(async () =>
        Response.json({ data: { store: { id: 'store-1', status: 'active' } } })
      );
    const first = await within(
      storeVerdict(HOST, 'https://api.test', slowThenFine as never, 0),
      4_000
    );
    expect((first as { ok: boolean }).ok).toBe(false);
    // inside the short memory: not asked again
    expect((await storeVerdict(HOST, 'https://api.test', slowThenFine as never, 1_000)).ok).toBe(
      false
    );
    expect(slowThenFine).toHaveBeenCalledTimes(1);
    // past it (well inside 60 s): asked again, and the answer is used
    expect((await storeVerdict(HOST, 'https://api.test', slowThenFine as never, 10_000)).ok).toBe(
      true
    );
    expect(slowThenFine).toHaveBeenCalledTimes(2);
  });

  it('keeps a real "not ok" answer for the full 60 s', async () => {
    const busy = vi
      .fn()
      .mockResolvedValueOnce(new Response('busy', { status: 503 }))
      .mockImplementation(async () =>
        Response.json({ data: { store: { id: 'store-1', status: 'active' } } })
      );
    expect((await storeVerdict(HOST, 'https://api.test', busy as never, 0)).ok).toBe(false);
    expect((await storeVerdict(HOST, 'https://api.test', busy as never, 10_000)).ok).toBe(false);
    expect(busy).toHaveBeenCalledTimes(1);
    expect((await storeVerdict(HOST, 'https://api.test', busy as never, 61_000)).ok).toBe(true);
  });

  it('keeps the last verdict when the lookup stalls after one answer (no flip to "not a store")', async () => {
    const answers = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ data: { store: { id: 'store-1', status: 'active' } } })
      )
      .mockImplementation(() => new Promise<Response>(() => {}));
    expect((await storeVerdict(HOST, 'https://api.test', answers as never, 0)).ok).toBe(true);
    const later = await within(
      storeVerdict(HOST, 'https://api.test', answers as never, 61_000),
      4_000
    );
    expect(later).not.toBe('held');
    expect((later as { ok: boolean }).ok).toBe(true);
  });
});

describe('a page that goes unstored is counted, masked', () => {
  it('counts UNSTORED / incomplete-render with no host or path, and stores nothing', async () => {
    const { markIncomplete, trackRender } = await import('../../apps/web/render-completeness');
    const cache = new MapCache();
    const counted: Array<[string, string]> = [];
    const verdictOk = async () => ({ ok: true as const, id: 'store-1' });
    const deps = {
      allow: parseAllowlist(HOST),
      r2,
      cache,
      build: BUILD,
      verdict: verdictOk,
      now: Date.now,
      count: (s: string, r: string) => void counted.push([s, r]),
    } as unknown as StoreEdgeDeps;
    const waits: Promise<unknown>[] = [];
    const res = await serveStoreEdge(
      new Request(`https://${HOST}/`, { headers: { accept: 'text/html' } }),
      { waitUntil: p => void waits.push(p) },
      () =>
        trackRender(async () => {
          markIncomplete();
          return page();
        }),
      deps
    );
    await res.text();
    await Promise.all(waits);
    expect(cache.m.size).toBe(0);
    expect(counted).toContainEqual(['UNSTORED', 'incomplete-render']);
    expect(JSON.stringify(counted)).not.toContain(HOST);
    // one request, one outcome: UNSTORED replaces MISS
    expect(counted.map(c => c[0])).toEqual(['UNSTORED']);
  });

  it('counts a complete first render once, as MISS', async () => {
    const { trackRender } = await import('../../apps/web/render-completeness');
    const counted: Array<[string, string]> = [];
    const deps = {
      allow: parseAllowlist(HOST),
      r2,
      cache: new MapCache(),
      build: BUILD,
      verdict: async () => ({ ok: true as const, id: 'store-1' }),
      now: Date.now,
      count: (s: string, r: string) => void counted.push([s, r]),
    } as unknown as StoreEdgeDeps;
    const waits: Promise<unknown>[] = [];
    const res = await serveStoreEdge(
      new Request(`https://${HOST}/`, { headers: { accept: 'text/html' } }),
      { waitUntil: p => void waits.push(p) },
      () => trackRender(async () => page()),
      deps
    );
    await res.text();
    await Promise.all(waits);
    expect(counted.map(c => c[0])).toEqual(['MISS']);
  });
});

describe('a late lookup answer is cancelled, not left holding its connection', () => {
  it('cancels the body of an answer that arrives after the deadline', async () => {
    const { withEdgeDeadline } = await import('../../apps/web/edge-deadline');
    const cancel = vi.fn();
    const late = new Response(new ReadableStream({ cancel }));
    const work = new Promise<Response>(resolve => setTimeout(() => resolve(late), 5_000));
    const raced = withEdgeDeadline(work).catch(e => e as Error);
    await vi.advanceTimersByTimeAsync(3_100);
    expect(((await raced) as Error).message).toContain('deadline');
    await vi.advanceTimersByTimeAsync(2_500);
    expect(cancel).toHaveBeenCalledTimes(1);
  });
  it('does not touch an answer that arrived in time', async () => {
    const { withEdgeDeadline } = await import('../../apps/web/edge-deadline');
    const cancel = vi.fn();
    const ok = new Response(new ReadableStream({ cancel }));
    await expect(withEdgeDeadline(Promise.resolve(ok))).resolves.toBe(ok);
    expect(cancel).not.toHaveBeenCalled();
  });
});

describe('a page asked for with any Accept the edge caches store is watched (fifth review)', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });
  it.each([
    ['*/*', { accept: '*/*' }],
    ['no Accept header', {} as Record<string, string>],
    ['an empty Accept', { accept: '' }],
    ['text/html', { accept: 'text/html' }],
  ])('a 503 read on a page requested with %s leaves it unstored', async (_n, headers) => {
    const { shouldWatchReads, trackRender } = await import('../../apps/web/render-completeness');
    const { installApiFetchForwarding, __resetForTests } =
      await import('../../apps/web/ssr-client-address');
    __resetForTests();
    globalThis.fetch = vi.fn(async () => new Response('', { status: 503 })) as never;
    installApiFetchForwarding('https://api.test');
    const cache = new MapCache();
    const deps = {
      allow: parseAllowlist(HOST),
      r2,
      cache,
      build: BUILD,
      verdict: async () => ({ ok: true as const, id: 'store-1' }),
      now: Date.now,
    } as unknown as StoreEdgeDeps;
    const waits: Promise<unknown>[] = [];
    const request = new Request(`https://${HOST}/ar`, { headers });
    const res = await serveStoreEdge(
      request,
      { waitUntil: p => void waits.push(p) },
      r =>
        trackRender(async () => {
          await globalThis.fetch('https://api.test/v1/public/x').catch(() => {});
          return page();
        }, shouldWatchReads(r)),
      deps
    );
    await res.text();
    await Promise.all(waits);
    expect(cache.m.size).toBe(0);
    __resetForTests();
  });
});

describe('the watcher and the edge caches always agree on what a page request is', () => {
  it.each([
    'text/html,application/xhtml+xml',
    'text/html',
    '*/*',
    '',
    'application/json',
    'text/x-component',
    'image/avif,image/webp,*/*;q=0.8',
    'application/json, text/plain, */*',
  ])('Accept %j', async accept => {
    const { shouldWatchReads } = await import('../../apps/web/render-completeness');
    const { acceptsHtmlDocument } = await import('../../apps/web/edge-html-lang');
    const withHeader = new Request('https://shop.example/ar/products', { headers: { accept } });
    expect(shouldWatchReads(withHeader)).toBe(
      acceptsHtmlDocument(withHeader.headers.get('accept'))
    );
  });
  it('and with no Accept header at all', async () => {
    const { shouldWatchReads } = await import('../../apps/web/render-completeness');
    const { acceptsHtmlDocument } = await import('../../apps/web/edge-html-lang');
    const bare = new Request('https://shop.example/ar/products');
    expect(shouldWatchReads(bare)).toBe(acceptsHtmlDocument(bare.headers.get('accept')));
    expect(shouldWatchReads(bare)).toBe(true);
  });
});
