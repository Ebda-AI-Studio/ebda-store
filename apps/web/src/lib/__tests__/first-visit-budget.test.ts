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
const { fetchPublicShippingZones } = await import('../shipping-public');
const { fetchPageDocument } = await import('../page-document');
const { bumpEpochs, resetEpochMemo, rememberedResolve, storeVerdict, resetStoreVerdicts } =
  await import('../../../store-edge-cache');

const MIN = 60_000;
const HOUR = 60 * MIN;
let clock: number;
let status: string;
/** Every API call, and whether the page had to wait for it (no stored answer to show). */
let calls: Array<{ path: string; blocking: boolean }>;
let dataCache: Map<string, { tags: string[]; body: string }>;

function answer(path: string): unknown {
  if (path.endsWith('/store/resolve'))
    return { success: true, data: { store: { id: ID, slug: 'quiet', status, template: 'qamar' } } };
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
    fetchPublicShippingZones(store.id),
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

  it('an answer read within 2 minutes after a purge may still be the old one: not shown past its 60 s', async () => {
    await purge([`store-domain:${HOST}`]);
    clock += 30_000; // another data centre's API copy can lag the purge by up to 60 s
    await getStoreOrNotFound(); // still says active
    await settle();
    status = 'suspended';
    clock += 61_000;
    expect((await getStoreOrNotFound()).status).toBe('suspended');
  });

  it('older than 6 h, or purges unreadable: the page waits for the API', async () => {
    await getStoreOrNotFound();
    await settle();
    status = 'suspended';
    clock += 6 * HOUR + 1;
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
