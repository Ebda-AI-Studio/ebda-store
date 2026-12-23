/**
 * The storefront Worker entry tidies addresses first, on every kind of store host.
 * Drives the entry itself (OpenNext and the Sentry wrapper are stubs), so it is red when the call is removed or moved down.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { BRAND } from '@ebda/shared';
import { clearMissMemo } from './resolve-miss-memo';

const next = vi.hoisted(() => ({
  seen: [] as string[],
  respond: null as null | ((r: Request) => Promise<Response>),
}));
vi.mock('./.open-next/worker.js', () => ({
  default: {
    fetch: async (r: Request) => {
      next.seen.push(r.url);
      return next.respond ? next.respond(r) : new Response('page');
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
  next.respond = null;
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
describe('documents on an unknown storefront host', () => {
  it.each(['/ar/returns', '/en/privacy', '/ar/cart'])(
    'returns a localized 404 for %s',
    async path => {
      resolver.mockImplementationOnce(async () => new Response('no store', { status: 404 }));
      const lang = path.split('/')[1];
      next.respond = async req => {
        if (new URL(req.url).pathname === `/${lang}/ebda-not-found-marker`) {
          return new Response(`<html lang="${lang}">Store not found</html>`, {
            status: 404,
            headers: { 'content-type': 'text/html' },
          });
        }
        return new Response('generic storefront fallback', {
          headers: { 'content-type': 'text/html' },
        });
      };
      const host = `ghost-${path.split('/').at(-1)}.${ZONE}`;
      const res = await ask(`https://${host}${path}`);
      expect(res.status).toBe(404);
      expect(res.headers.get('cache-control')).toBe('private, no-store');
      expect(await res.text()).toContain(`<html lang="${lang}">Store not found`);
    }
  );

  it('does not change the status of a document on a resolved shop', async () => {
    next.respond = async () =>
      new Response('shop policy', { headers: { 'content-type': 'text/html' } });
    const res = await ask(`https://known-policy.${ZONE}/ar/returns`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('shop policy');
  });

  it('does not turn a resolver outage into a missing shop', async () => {
    resolver.mockImplementationOnce(async () => new Response('busy', { status: 503 }));
    next.respond = async () =>
      new Response('try again', { headers: { 'content-type': 'text/html' } });
    const res = await ask(`https://busy-policy.${ZONE}/ar/returns`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('try again');
  });
});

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

describe('Server-Timing on storefront HTML (Ruling WEB-TTFB-TIMING-1)', () => {
  const html = (body = 'page') =>
    new Response(`<html>${body}</html>`, {
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });

  it('lists the phases the request waited for: the store lookup, the API storage tally, the render and the total', async () => {
    const original = resolver.getMockImplementation()!;
    resolver.mockImplementation(async () =>
      Response.json(
        { data: { store: { id: 's1', status: 'active', settings: { defaultLanguage: 'ar' } } } },
        {
          headers: {
            'server-timing': 'handler;dur=20.0, d1;desc="2";dur=11.5, auth-state;desc="1";dur=7.0',
          },
        }
      )
    );
    next.respond = async () => {
      await globalThis.fetch('https://api.ebda.app/api/v1/public/store/resolve', {
        headers: { 'x-store-domain': 'shop-one.example' },
      });
      await globalThis.fetch('https://api.ebda.app/api/v1/public/products?limit=24');
      await globalThis.fetch('https://api.ebda.app/api/v1/auth/me');
      return html();
    };
    try {
      const res = await ask('https://shop-one.example/ar');
      const value = res.headers.get('server-timing') ?? '';
      const names = value.split(',').map(p => p.trim().split(';')[0]);
      expect(names).toEqual(
        expect.arrayContaining([
          'resolve',
          'auth',
          'data',
          'api-handler',
          'api-d1',
          'api-auth-state',
          'origin',
          'total',
        ])
      );
      expect(value).toMatch(/api-d1;desc="\d+";dur=\d+\.\d/);
      expect(value).toMatch(/total;dur=\d+\.\d$/);
      // names and durations only: no host, path, id or query
      expect(value).not.toMatch(/shop-one|example|products|limit|s1|ebda\.app/);
    } finally {
      resolver.mockImplementation(original);
    }
  });

  it('is on HTML only: a redirect, JSON or an asset carries none', async () => {
    next.respond = async () => Response.json({ ok: true });
    expect((await ask('https://shop-one.example/api/x')).headers.get('server-timing')).toBeNull();
    next.respond = async () => new Response('body{}', { headers: { 'content-type': 'text/css' } });
    expect(
      (await ask('https://shop-one.example/ar/x.css')).headers.get('server-timing')
    ).toBeNull();
  });

  it('a page with no API call still reports the render and the total', async () => {
    next.respond = async () => html();
    const value = (await ask('https://shop-two.example/ar')).headers.get('server-timing') ?? '';
    expect(value).toMatch(/origin;dur=\d+\.\d/);
    expect(value).toMatch(/total;dur=\d+\.\d/);
    expect(value).not.toContain('data;');
  });
});

// G8 / row 3303: an unknown host on the old base used to cost two trips (302, then a 404 on the new base).
describe('legacy host redirect asks the resolver first (G8)', () => {
  const seenHosts = () => resolver.mock.calls.length;

  it('a host the resolver answers 404 for gets the ordinary answer here: no redirect hop', async () => {
    resolver.mockImplementationOnce(async () => new Response('no store', { status: 404 }));
    const res = await ask('https://ghost-g8-a.ebda.app/');
    expect(res.status).not.toBe(302);
    expect(res.headers.get('location')).toBeNull();
    expect(res.status).toBe(404); // the same answer as an unknown shop on the new base, on this very request
    expect(next.seen).toEqual(['https://ghost-g8-a.ebda.app/ebda-not-found-marker']);
  });

  it('a repeat request for an unknown host (verdict remembered, 10 s miss memo gone) still gets no redirect hop (row 3735)', async () => {
    resolver.mockImplementationOnce(async () => new Response('no store', { status: 404 }));
    const first = await ask('https://ghost-g8-d.ebda.app/ar');
    expect(first.status).not.toBe(302);
    // memo and verdict both last 10 s; a purge can clear the memo while the verdict still says no
    clearMissMemo('ghost-g8-d.ebda.app');
    const asked = seenHosts();
    const again = await ask('https://ghost-g8-d.ebda.app/ar');
    expect(again.status).not.toBe(302);
    expect(again.headers.get('location')).toBeNull();
    expect(seenHosts()).toBe(asked); // answered from the remembered verdict, no new resolver call
    expect(again.status).toBe(404); // the remembered "no" answers even with the memo gone
  });

  it.each(['/ar/returns', '/ar/cart', '/en/privacy'])(
    'answers %s on an unknown old address with the 404, never a policy or cart page',
    async path => {
      resolver.mockImplementationOnce(async () => new Response('no store', { status: 404 }));
      next.respond = async req =>
        new Response('<html>page</html>', {
          status: req.url.endsWith('/ebda-not-found-marker') ? 404 : 200,
          headers: { 'content-type': 'text/html' },
        });
      const res = await ask(`https://ghost-x${path.split('/').at(-1)}.ebda.app${path}`);
      expect(res.status).toBe(404);
      expect(res.headers.get('location')).toBeNull();
    }
  );

  it('a shop opened after a "no" is redirected again once the ten seconds are over', async () => {
    vi.useFakeTimers();
    try {
      resolver.mockImplementationOnce(async () => new Response('no store', { status: 404 }));
      const url = 'https://late-g8-e.ebda.app/ar';
      expect((await ask(url)).status).not.toBe(302);
      await vi.advanceTimersByTimeAsync(9_900);
      await ask(url); // reading the remembered "no" must not make it last longer
      await vi.advanceTimersByTimeAsync(100);
      expect((await ask(url)).status).toBe(302);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a host that resolves to a store is still redirected to the new base (OLD-SHOP-REDIRECT-1 unchanged)', async () => {
    const res = await ask('https://real-g8-b.ebda.app/products/x?q=1');
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(`https://real-g8-b.${ZONE}/products/x?q=1`);
    expect(next.seen).toEqual([]);
    expect(seenHosts()).toBeGreaterThan(0);
  });

  it('a resolver that cannot answer (5xx) keeps the redirect: only a definitive 404 skips it', async () => {
    resolver.mockImplementationOnce(async () => new Response('boom', { status: 503 }));
    const res = await ask('https://flaky-g8-c.ebda.app/');
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(`https://flaky-g8-c.${ZONE}/`);
  });
});
