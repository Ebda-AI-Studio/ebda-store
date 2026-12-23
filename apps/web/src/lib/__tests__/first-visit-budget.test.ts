import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * Ruling RESOLVE-SWR-2: the first visitor after a quiet hour does not wait for the API.
 *
 * A call budget (like the API's latency-budget test): the real store lookup and the real product page reads run against a
 * fake R2 and a fake Next data cache, and every API call the page has to WAIT for is counted. Each one costs a shopper
 * 0.5 to 2 s on a quiet shop. The counts fail when a blocking call comes back.
 */
const h = vi.hoisted(() => {
  const objects = new Map<string, string>();
  const state = { down: false, waits: [] as Promise<unknown>[] };
  return {
    objects,
    state,
    r2: {
      get: async (k: string) => {
        if (state.down) throw new Error('R2 unavailable');
        return objects.has(k) ? { text: async () => objects.get(k)! } : null;
      },
      put: async (k: string, v: string) => void objects.set(k, v),
    },
  };
});
const HOST = 'quiet-shop.example';
const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

vi.mock('next/headers', () => ({
  headers: async () => ({ get: (k: string) => (k === 'x-store-domain' ? HOST : null) }),
}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
  permanentRedirect: vi.fn(),
}));
vi.mock('@opennextjs/cloudflare', () => ({
  getCloudflareContext: () => ({
    env: { NEXT_INC_CACHE_R2_BUCKET: h.r2 },
    ctx: { waitUntil: (p: Promise<unknown>) => void h.state.waits.push(p) },
  }),
}));

const { getStoreOrNotFound } = await import('../store-resolver');
const cache = await import('../store-resolve-cache');
const { fetchCodOffer } = await import('../cod-offer');
const { fetchInitialProduct, fetchProductDetailLayoutSettings } =
  await import('../../app/products/[slug]/ProductDetailBody');
const { fetchPublicShippingZonesServer } = await import('../shipping-public-server');
const { fetchPageDocument } = await import('../page-document');
const {
  bumpEpochs,
  resetEpochMemo,
  rememberedResolve,
  serveStoreEdge,
  storeVerdict,
  resetStoreVerdicts,
} = await import('../../../store-edge-cache');

const MIN = 60_000;
const HOUR = 60 * MIN;
let clock: number;
let status: string;
/** The shop the address belongs to. */
let owner: string;
/** Every API call, and whether the page had to wait for it (no stored answer to show). */
let calls: Array<{ path: string; blocking: boolean }>;
let dataCache: Map<string, { tags: string[]; body: string }>;

function answer(path: string): unknown {
  if (path.endsWith('/store/resolve'))
    return {
      success: true,
      data: { store: { id: owner, slug: 'quiet', status, template: 'qamar' } },
    };
  if (path.includes('/public/products/')) return { data: { product: { id: 'p', slug: 'one' } } };
  if (path.endsWith('/payments/config')) return { success: true, data: { cod: {} } };
  return { data: {} };
}

/** Next's data cache: a stored answer is shown at once (and refreshed behind it); no-store and unknown ones block. */
const fakeFetch = async (
  input: unknown,
  init: { cache?: string; next?: { revalidate?: number; tags?: string[] } } = {}
) => {
  const url = String(input);
  const path = new URL(url).pathname;
  const stored = init.cache === 'no-store' ? undefined : dataCache.get(url);
  calls.push({ path, blocking: !stored });
  const body = stored?.body ?? JSON.stringify(answer(path));
  if (init.cache !== 'no-store' && init.next)
    dataCache.set(url, { tags: init.next.tags ?? [], body });
  return new Response(body, { status: 200 });
};

/** What POST /api/revalidate does: the epochs, and the tagged answers of the data cache. */
async function purge(tags: string[]) {
  await bumpEpochs(h.r2, tags, clock);
  for (const [k, v] of dataCache) if (v.tags.some(t => tags.includes(t))) dataCache.delete(k);
}
const settle = async () => {
  await Promise.all(h.state.waits.splice(0));
  await new Promise(r => setTimeout(r, 0));
};
/** A visit served by a Worker that has just started: nothing in memory. */
function newIsolate() {
  cache.__resetResolveCacheForTest(() => {});
  resetEpochMemo();
  resetStoreVerdicts();
}
async function visitProductPage() {
  calls = [];
  const store = await getStoreOrNotFound();
  await Promise.all([
    fetchInitialProduct('one', store),
    fetchProductDetailLayoutSettings(store.id),
    fetchPublicShippingZonesServer(store.id),
    fetchCodOffer(store),
    fetchPageDocument(store.id, 'product'),
  ]);
  const blocking = calls
    .filter(c => c.blocking && !c.path.endsWith('/store/resolve'))
    .map(c => c.path);
  return { store, blocking };
}

beforeEach(() => {
  clock = 1_800_000_000_000;
  status = 'active';
  owner = ID;
  calls = [];
  dataCache = new Map();
  h.objects.clear();
  h.state.down = false;
  h.state.waits.length = 0;
  newIsolate();
  vi.stubGlobal('fetch', vi.fn(fakeFetch));
  vi.spyOn(Date, 'now').mockImplementation(() => clock);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** The lookup's API call hangs until released, so a page that still renders did not wait for it. */
function holdLookup() {
  let release = () => {};
  const gate = new Promise<void>(r => (release = r));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: Parameters<typeof fakeFetch>[1]) => {
      const res = await fakeFetch(input, init);
      if (String(input).endsWith('/store/resolve')) await gate;
      return res;
    })
  );
  return release;
}

describe('first visit after a quiet hour: API calls the product page waits for', () => {
  it('budget 0: a Worker that just started shows the page without waiting for the API', async () => {
    await visitProductPage();
    await settle();
    clock += 5 * HOUR;
    newIsolate();
    const release = holdLookup();
    const visit = await visitProductPage(); // would hang here if the page waited for the lookup
    expect(visit.store.id).toBe(ID);
    expect(visit.blocking).toEqual([]);
    expect(calls.filter(c => c.path.endsWith('/store/resolve'))).toHaveLength(1); // refreshed once, behind the page
    release();
    await settle();
  });

  it('after an order (product purge) only the product itself is read again', async () => {
    await visitProductPage();
    await settle();
    clock += 10 * MIN;
    await purge([`products:${ID}`, `categories:${ID}`, `bundles:${ID}`]);
    clock += HOUR;
    newIsolate();
    const release = holdLookup();
    const visit = await visitProductPage();
    expect(visit.blocking).toEqual([expect.stringMatching(/\/public\/products\/one$/)]);
    release();
    await settle();
  });

  it('the next visitor gets the refreshed answer', async () => {
    await getStoreOrNotFound();
    await settle();
    clock += HOUR;
    status = 'suspended'; // changed with no purge: the worst case
    expect((await getStoreOrNotFound()).status).toBe('active');
    await settle();
    expect((await getStoreOrNotFound()).status).toBe('suspended');
  });
});

describe('a closed, moved or changed shop is never served from the old answer', () => {
  it.each([
    ['suspended or plan ended (address purge)', [`store-domain:${HOST}`]],
    ['suspended or plan ended (store purge)', [`layout:${ID}`]],
    ['phone-app settings', [`pwa:${ID}`]],
    ['an unknown purge clears everything', ['something-new']],
  ])('%s: the very next visit asks the API', async (_what, tags) => {
    await getStoreOrNotFound();
    await settle();
    clock += HOUR;
    status = 'suspended';
    await purge(tags);
    clock += 3_000; // past the 2 s epoch memo
    expect((await getStoreOrNotFound()).status).toBe('suspended');
    newIsolate();
    expect((await getStoreOrNotFound()).status).toBe('suspended');
  });

  // the API's two copies in another data centre can lag a purge by 60 s + 120 s
  it.each([30, 130, 180, 290])(
    'an answer read %i s after a purge may still be the old one: not shown past its 60 s',
    async seconds => {
      await purge([`store-domain:${HOST}`]);
      clock += seconds * 1000;
      await getStoreOrNotFound(); // still says active
      await settle();
      status = 'suspended';
      clock += 61_000;
      expect((await getStoreOrNotFound()).status).toBe('suspended');
    }
  );

  it.each([
    ['the purge the move sends', [`store-domain:${HOST}`, 'store-slug:shop-b', `layout:${OTHER}`]],
    ['the address purge alone', [`store-domain:${HOST}`]],
  ])('a domain that moved from shop A to shop B never shows A again: %s', async (_what, tags) => {
    expect((await getStoreOrNotFound()).id).toBe(ID);
    await settle();
    clock += HOUR;
    owner = OTHER;
    await purge(tags);
    clock += 3_000;
    expect((await getStoreOrNotFound()).id).toBe(OTHER); // the Worker that remembered A
    newIsolate();
    expect((await getStoreOrNotFound()).id).toBe(OTHER);
    await settle();
    clock += HOUR;
    newIsolate();
    expect((await getStoreOrNotFound()).id).toBe(OTHER);
  });

  it('a newer answer that could not be stored is asked again, not replaced by the older stored one', async () => {
    await getStoreOrNotFound();
    await settle();
    clock += 2 * MIN;
    const put = vi.spyOn(h.r2, 'put').mockRejectedValue(new Error('R2 write failed'));
    status = 'suspended';
    await getStoreOrNotFound();
    await settle(); // the refresh: in memory only
    put.mockRestore();
    clock += 2 * MIN;
    expect((await getStoreOrNotFound()).status).toBe('suspended');
  });

  it('6 h old, or purges unreadable: the page waits for the API', async () => {
    await getStoreOrNotFound();
    await settle();
    status = 'suspended';
    clock += 6 * HOUR;
    expect((await getStoreOrNotFound()).status).toBe('suspended');
    await settle();
    status = 'active';
    clock += HOUR;
    resetEpochMemo();
    h.state.down = true;
    expect((await getStoreOrNotFound()).status).toBe('active');
  });

  it('an unknown address is asked again after its 30 s, never remembered longer', async () => {
    const missing = vi.fn(async () => new Response('{"success":false}', { status: 404 }));
    vi.stubGlobal('fetch', missing);
    await expect(getStoreOrNotFound()).rejects.toThrow('NEXT_NOT_FOUND');
    await settle();
    clock += 31_000;
    vi.stubGlobal('fetch', vi.fn(fakeFetch));
    expect((await getStoreOrNotFound()).id).toBe(ID);
  });
});

describe('a purge that is lost: a stored page ends 6 h after its store lookup was read', () => {
  let pages: Map<string, Response>;
  beforeEach(() => void (pages = new Map()));
  /** One visit to a stored page, wired like sentry-worker-entry.ts: how it was served, and what it shows of the shop. */
  const open = async (path = '/ar/about', show: 'status' | 'id' = 'status') => {
    const res = await serveStoreEdge(
      new Request(`https://${HOST}${path}`, { headers: { accept: 'text/html' } }),
      { waitUntil: p => void h.state.waits.push(p) },
      async () =>
        new Response(`<html>${(await getStoreOrNotFound())[show]}</html>`, {
          headers: { 'content-type': 'text/html; charset=utf-8' },
        }),
      {
        allow: new Set([HOST]),
        r2: h.r2,
        cache: {
          match: async (k: string) => pages.get(k)?.clone(),
          put: async (k: string, r: Response) => void pages.set(k, r),
        },
        build: 'aaaaaaaa-1111-4111-8111-111111111111',
        verdict: host => storeVerdict(host, 'https://api.example/api/v1', rememberedResolve(h.r2)),
        now: () => clock,
      }
    );
    const seen = `${res.headers.get('x-store-edge') ?? 'NOT-STORED'} ${/<html>([\w-]+)/.exec(await res.text())?.[1]}`;
    while (h.state.waits.length) await settle();
    return seen;
  };
  /** A lookup read `age` ago, and nothing in memory. */
  const lookupOf = async (age: number) => {
    await getStoreOrNotFound();
    await settle();
    clock += age;
    newIsolate();
  };

  it.each([
    ['just read', 0, 6 * HOUR],
    ['4 h old', 4 * HOUR, 2 * HOUR],
    ['already 5 h old: its page lives 1 h more', 5 * HOUR, HOUR],
    ['6 h old, so read again', 6 * HOUR, 6 * HOUR],
  ])('lookup %s', async (_what, age, life) => {
    await lookupOf(age);
    expect(await open()).toBe('MISS active');
    status = 'suspended';
    const stored = new Map([...pages].map(([k, v]) => [k, v.clone()]));
    clock += life - 1000;
    newIsolate();
    expect(await open()).toBe('STALE active');
    pages = stored; // the page of the first visit again, without the refresh
    clock += 1000;
    newIsolate();
    expect(await open()).toBe('NOT-STORED suspended');
  });

  it('however the visits fall, the old state is gone 6 h after it was last read', async () => {
    for (const step of [HOUR, 2.9 * HOUR, 4.9 * HOUR, 5.9 * HOUR]) {
      pages.clear();
      h.objects.clear();
      newIsolate();
      status = 'active';
      await open();
      const read = clock;
      status = 'suspended';
      for (let i = 0; i < 12; i++) {
        clock += step;
        newIsolate();
        // another page each time too: it is built from the lookup, not from a stored page
        const seen = [await open(), await open(`/ar/p${i}`)];
        if (clock - read >= 6 * HOUR)
          expect(seen.join(), `every ${step / HOUR} h`).not.toMatch(/active/);
      }
    }
  });

  it('a lookup that was purged does not shorten the page that was built from a new one', async () => {
    await lookupOf(4 * HOUR);
    await purge([`layout:${ID}`]);
    clock += 3_000;
    expect(await open()).toBe('MISS active');
    clock += 305_000; // a copy built within 5 min of a purge ends with that window
    newIsolate();
    expect(await open()).toBe('MISS active');
    clock += 5 * HOUR;
    newIsolate();
    expect(await open()).toBe('STALE active');
  });

  it('a lookup stamped by a clock that runs ahead does not make the page live longer', async () => {
    await lookupOf(0);
    clock -= 20_000; // this machine is 20 s behind the one that read the lookup
    expect(await open()).toBe('MISS active');
    clock += 6 * HOUR;
    newIsolate();
    expect((await open()).split(' ')[0]).toBe('MISS');
  });

  it('an unreadable lookup counts as the oldest one a page may use: that page is not served again', async () => {
    await lookupOf(4 * HOUR);
    h.objects.set(`resolve-lkg/${HOST}`, '{broken');
    expect(await open()).toBe('MISS active');
    clock += 1000;
    expect(await open()).toBe('MISS active');
    clock += 1000;
    expect(await open()).toBe('HIT active'); // the lookup was stored again
  });

  it.each([
    ['the purge the move sends', [`store-domain:${HOST}`, 'store-slug:shop-b', `layout:${OTHER}`]],
    ['the address purge alone', [`store-domain:${HOST}`]],
  ])('a domain that moved never shows a stored page of the old shop: %s', async (_what, tags) => {
    expect(await open('/ar/about', 'id')).toBe(`MISS ${ID}`);
    const pagesOfOldShop = new Map([...pages].map(([k, v]) => [k, v.clone()]));
    clock += HOUR;
    expect(await open('/ar/about', 'id')).toBe(`STALE ${ID}`); // it is stored, and would be served
    clock += MIN;
    owner = OTHER;
    await purge(tags);
    clock += 3_000;
    expect(await open('/ar/about', 'id')).toBe(`MISS ${OTHER}`);
    pages = pagesOfOldShop; // another data centre, which still holds the old shop's page
    newIsolate();
    expect(await open('/ar/about', 'id')).toBe(`MISS ${OTHER}`);
    clock += 305_000; // a copy built within 5 min of a purge ends with that window
    newIsolate();
    expect(await open('/ar/about', 'id')).toBe(`MISS ${OTHER}`);
    clock += 2 * HOUR;
    newIsolate();
    expect(await open('/ar/about', 'id')).toBe(`STALE ${OTHER}`);
  });
});

it("two shops never share the cash-on-delivery answer (Next's own cache key)", async () => {
  const { IncrementalCache } = await import('next/dist/server/lib/incremental-cache');
  const keyOf = async (id: string) => {
    const spy = vi.fn(fakeFetch);
    vi.stubGlobal('fetch', spy);
    await fetchCodOffer({ id });
    const [url, init] = spy.mock.calls[0];
    return IncrementalCache.prototype.generateCacheKey.call(
      { fetchCacheKeyPrefix: '' } as never,
      String(url),
      init as RequestInit
    );
  };
  expect(await keyOf('shop-a')).toBe(await keyOf('shop-a'));
  expect(await keyOf('shop-a')).not.toBe(await keyOf('shop-b'));
});

describe('the edge check of the shop (language redirect, storing a page) uses the same remembered answer', () => {
  const api = 'https://api.example/api/v1';

  it('only the lookup itself is answered from memory, never another call for the same shop', async () => {
    await getStoreOrNotFound();
    await settle();
    calls = [];
    await rememberedResolve(
      h.r2,
      fetch,
      () => clock
    )(`${api}/payments/config`, {
      headers: { 'x-store-domain': HOST },
    });
    expect(calls).toHaveLength(1);
  });

  const verdict = (host = HOST) =>
    storeVerdict(
      host,
      api,
      rememberedResolve(h.r2, fetch, () => clock),
      clock
    );

  it('a remembered shop needs no API call; a purge brings the call back', async () => {
    await getStoreOrNotFound();
    await settle();
    clock += HOUR;
    calls = [];
    expect(await verdict()).toMatchObject({ ok: true, id: ID });
    expect(calls).toEqual([]);

    status = 'suspended';
    await purge([`store-domain:${HOST}`]);
    clock += 61_000;
    expect((await verdict()).ok).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it("one shop's answer is never used for another address", async () => {
    await getStoreOrNotFound();
    await settle();
    calls = [];
    await verdict('other-shop.example');
    expect(calls).toHaveLength(1);
  });

  it('no remembered answer, or R2 down: asks the API', async () => {
    calls = [];
    h.state.down = true;
    expect((await verdict()).ok).toBe(true);
    expect(calls).toHaveLength(1);
  });
});
