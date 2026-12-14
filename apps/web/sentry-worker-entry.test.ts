/**
 * The storefront Worker entry tidies addresses first, on every kind of store host.
 * Drives the entry itself (OpenNext and the Sentry wrapper are stubs), so it is red when the call is removed or moved down.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { BRAND } from '@ebda/shared';

const next = vi.hoisted(() => ({ seen: [] as string[] }));
vi.mock('./.open-next/worker.js', () => ({
  default: {
    fetch: async (r: Request) => {
      next.seen.push(r.url);
      return new Response('page');
    },
  },
}));
vi.mock('@sentry/cloudflare', () => ({
  withSentry: (_options: unknown, handler: unknown) => handler,
}));

const env = {
  STOREFRONT_LOCALE_PATHS: 'true',
  STOREFRONT_LOCALE_PATHS_STORES: 'all',
  LEGACY_STORE_HOST_REDIRECT: 'temporary',
};
const cached: string[] = [];
const resolver = vi.fn(async () =>
  Response.json({
    data: { store: { id: 's1', status: 'active', settings: { defaultLanguage: 'ar' } } },
  })
);
type Entry = { fetch(r: Request, env: unknown, ctx: unknown): Promise<Response> };
let entry: Entry;

beforeAll(async () => {
  vi.stubEnv('EBDA_STORE_ZONE_ENABLED', 'true');
  // Before the import: the entry wraps the fetch it finds when it loads.
  vi.stubGlobal('fetch', resolver);
  vi.stubGlobal('caches', {
    default: {
      match: async (key: string | Request) =>
        void cached.push(typeof key === 'string' ? key : key.url),
      put: async (key: string | Request, res: Response) =>
        void cached.push(
          `${typeof key === 'string' ? key : key.url} ${JSON.stringify([...res.headers])}`
        ),
    },
  });
  entry = (await import('./sentry-worker-entry')).default as unknown as Entry;
});
afterAll(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
beforeEach(() => {
  cached.length = 0;
  next.seen.length = 0;
  resolver.mockClear();
});

async function ask(url: string, method = 'GET') {
  const pending: Promise<unknown>[] = [];
  const res = await entry.fetch(new Request(url, { method }), env, {
    waitUntil: (p: Promise<unknown>) => void pending.push(p),
  });
  await Promise.all(pending);
  return res;
}
/** Every address a browser is sent to, until a page answers. */
async function walk(url: string): Promise<string[]> {
  const hops: string[] = [];
  for (let at = url; hops.length < 6; ) {
    const location = (await ask(at)).headers.get('location');
    if (!location) return hops;
    at = new URL(location, at).toString();
    hops.push(at);
  }
  throw new Error(`no page after ${hops.length} redirects`);
}

const KEEP = 'utm_source=ig&fbclid=f1&q=linen&lang=en&token=t1&returnTo=%2Fcart';

const ZONE = BRAND.hosts.storeZone;
// [host, where a normal visit to /products/x goes]
const HOSTS: [string, string[]][] = [
  ['one.ebda.app', [`https://one.${ZONE}/products/x`, `https://one.${ZONE}/ar/products/x`]],
  [`two.${ZONE}`, [`https://two.${ZONE}/ar/products/x`]],
  ['shop-three.example', ['https://shop-three.example/ar/products/x']],
  ['www.shop-four.example', ['https://shop-four.example/ar/products/x']],
];

describe.each(HOSTS)('addresses are tidied first: %s', (host, normal) => {
  it('answers on the same host and path, before anything else runs', async () => {
    const res = await ask(`https://${host}/products/x?rememberMe=1x1&${KEEP}&acceptedLegal=1x1`);
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe(`https://${host}/products/x?${KEEP}`);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(cached).toEqual([]);
    expect(resolver).not.toHaveBeenCalled();
    expect(next.seen).toEqual([]);
  });

  it('then goes the normal way to the page with the tidy address', async () => {
    const hops = await walk(`https://${host}/products/x?rememberMe=1x1&${KEEP}`);
    expect(hops).toEqual([`https://${host}/products/x`, ...normal].map(u => `${u}?${KEEP}`));
    expect(JSON.stringify([hops, cached, next.seen])).not.toContain('1x1');
  });

  it('adds no step to a normal visit and keeps its address', async () => {
    expect(await walk(`https://${host}/products/x?${KEEP}`)).toEqual(
      normal.map(u => `${u}?${KEEP}`)
    );
  });

  it('leaves api addresses and sent forms to Next', async () => {
    const api = `https://${host}/api/x?rememberMe=1`;
    const sent = `https://${host}/ar/products/x?rememberMe=1`;
    expect((await ask(sent, 'POST')).status).toBe(200);
    expect(next.seen).toEqual([sent]);
    if (!host.startsWith('www.')) {
      expect((await ask(api)).status).toBe(200);
      expect(next.seen).toEqual([sent, api]);
    }
  });
});

it('an order link is not changed', async () => {
  expect(await walk('https://shop-five.example/o/tok_1?lang=ar')).toEqual([]);
  expect(next.seen).toEqual(['https://shop-five.example/o/tok_1?lang=ar']);
});
