import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from '@/app/api/i18n/route';
import ar from '../messages/ar.json';
import { I18N_VERSION } from '../route-messages';

const call = (qs: string, host = 'store.test') =>
  GET(new Request(`https://${host}/api/i18n?${qs}`, { headers: { host } }));

// The route reads the catalogues through the Worker's ASSETS binding (/i18n/<locale>.json, a byte copy made at build time). Here the
// binding serves the real file that copy is made from, so the shape/status/cache contract below is asserted against the real texts.
const assetRequests: string[] = [];
const networkFetches: string[] = [];
let assetsUp = true;
let noWorker = false; // `next dev`: there is no Worker context
vi.mock('@opennextjs/cloudflare', () => ({
  getCloudflareContext: () => {
    if (noWorker) throw new Error('no cloudflare context in next dev');
    return {
      env: {
        ASSETS: {
          fetch: async (req: Request) => {
            const u = new URL(req.url);
            assetRequests.push(`${u.host}${u.pathname}`);
            const m = /^\/i18n\/(ar|en)\.json$/.exec(u.pathname);
            if (!assetsUp || !m) return new Response('not found', { status: 404 });
            return new Response(readFileSync(path.join(__dirname, `../messages/${m[1]}.json`)), {
              headers: { 'content-type': 'application/json' },
            });
          },
        },
      },
    };
  },
}));
beforeEach(() => {
  assetRequests.length = 0;
  networkFetches.length = 0;
  assetsUp = true;
  noWorker = false;
  // Any network fetch from the route is a bug: record it (and fail it) so a test can assert there was none.
  vi.stubGlobal('fetch', async (input: unknown) => {
    networkFetches.push(String(input));
    throw new Error('the i18n route must not use the network');
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('GET /api/i18n under `next dev` (no Worker bindings, no emitted public/i18n copy)', () => {
  it('serves the real texts from the source catalogue, so a dev server started without predev still has them', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    noWorker = true;
    const prev = process.cwd();
    process.chdir(path.join(__dirname, '../../..')); // next dev runs with cwd = apps/admin
    try {
      vi.resetModules();
      const fresh = (await import('@/app/api/i18n/route')).GET;
      const res = await fresh(
        new Request('https://store.test/api/i18n?l=ar&n=nav&v=' + I18N_VERSION)
      );
      expect(res.status).toBe(200);
    } finally {
      process.chdir(prev);
    }
  });

  it('outside development a missing Worker context is a 503, never a disk read', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    noWorker = true;
    vi.resetModules();
    const fresh = (await import('@/app/api/i18n/route')).GET;
    const res = await fresh(
      new Request('https://store.test/api/i18n?l=ar&n=nav&v=' + I18N_VERSION)
    );
    expect(res.status).toBe(503);
  });
});

describe('GET /api/i18n', () => {
  it('reads the catalogue through the ASSETS binding on a fixed host, not from a bundled import', async () => {
    await call('l=en&n=nav');
    expect(assetRequests).toEqual(['assets.local/i18n/en.json']);
  });

  it('a foreign Host header or URL host never makes the Worker fetch from that host (no SSRF, no poisoned cache)', async () => {
    const res = await call('l=ar&n=nav', 'attacker.example');
    expect(res.status).toBe(200);
    expect(networkFetches).toEqual([]);
    for (const r of assetRequests) expect(r.startsWith('assets.local/')).toBe(true);
    expect(assetRequests.join(' ')).not.toContain('attacker');
    // a locale that is not on the allowlist never reaches the asset layer at all
    assetRequests.length = 0;
    expect((await call('l=..%2F..%2Fsecret&n=nav', 'attacker.example')).status).toBe(400);
    expect(assetRequests).toEqual([]);
    expect(networkFetches).toEqual([]);
  });

  it('answers 503 and never caches it when the asset is missing, and recovers once it is back', async () => {
    vi.resetModules(); // a fresh isolate: nothing parsed yet
    const fresh = (await import('@/app/api/i18n/route')).GET;
    const ask = () =>
      fresh(new Request('https://store.test/api/i18n?l=ar&n=nav&v=' + I18N_VERSION));
    assetsUp = false;
    const res = await ask();
    expect(res.status).toBe(503);
    expect(res.headers.get('cache-control')).toBe('no-store');
    assetsUp = true;
    expect((await ask()).status).toBe(200);
  });

  it('returns exactly the asked namespaces, cached for good when the hash is THIS build', async () => {
    const res = await call(`l=ar&n=nav,common&v=${I18N_VERSION}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('immutable');
    expect(res.headers.get('x-i18n-version')).toBe(I18N_VERSION);
    const body = (await res.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['common', 'nav']);
    expect(body.nav).toEqual((ar as Record<string, unknown>).nav);
  });

  it('a hash that is not this build (a deploy rolling out, an old tab) is never cached', async () => {
    const res = await call('l=ar&n=nav&v=some-other-build');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    // the client compares this with the hash it asked for and keeps nothing on a mismatch
    expect(res.headers.get('x-i18n-version')).toBe(I18N_VERSION);
  });

  it('without a hash it is only cached briefly', async () => {
    const res = await call('l=en&n=nav');
    expect(res.headers.get('cache-control')).toBe('public, max-age=300');
  });

  it('refuses an unknown language, no namespaces, too many, or a namespace that does not exist', async () => {
    expect((await call('l=fr&n=nav')).status).toBe(400);
    expect((await call('l=ar')).status).toBe(400);
    expect(
      (await call(`l=ar&n=${Array.from({ length: 61 }, (_, i) => `n${i}`).join(',')}`)).status
    ).toBe(400);
    expect((await call('l=ar&n=nav,notANamespace')).status).toBe(404);
    // Names every object has are not namespaces.
    for (const n of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
      expect((await call(`l=ar&n=nav,${n}`)).status, n).toBe(404);
    }
  });
});
