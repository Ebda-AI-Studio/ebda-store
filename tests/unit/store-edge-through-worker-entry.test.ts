// Review of #1529 (sixth, finding 2): the production wiring. The edge caches treat a response that has NO render scope as complete,
// so if the Worker entry lost its `trackRender` call, a page built from a 503 read would be stored again while every other test
// stayed green. These tests go through the real Worker entry (default export), with Next and the API faked.
import { rmSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEMO_EDGE_API_URL } from '../../apps/web/demo-edge-cache';

const HOST = 'shop-a.ebda.app';
const BUILD = 'aaaaaaaa-1111-4111-8111-111111111111';
const API = new URL(DEMO_EDGE_API_URL).origin;

/** What the faked API answers to the page's own read (the store lookup always answers: an active store). */
let pageReadStatus = 200;
const realFetch = globalThis.fetch;

// The entry imports a build artifact that does not exist outside a Cloudflare build; the path must resolve for vitest to mock it,
// so a placeholder is made BEFORE the mock is registered (hoisted) and removed again after the run.
const placeholder = vi.hoisted(() => {
  const fs = process.getBuiltinModule('node:fs');
  const path = process.getBuiltinModule('node:path');
  const dir = path.join(process.cwd(), 'apps/web/.open-next');
  const created = !fs.existsSync(dir);
  if (created) {
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'worker.js'), 'export default {};\n');
  }
  return { dir, created };
});

vi.mock('@sentry/cloudflare', () => ({
  withSentry: (_options: unknown, handler: unknown) => handler,
}));
vi.mock('../../apps/web/.open-next/worker.js', () => ({
  default: {
    // the faked Next: a page render that reads the API once, as a storefront page does
    async fetch() {
      const res = await fetch(`${API}/api/v1/public/products?store=s1`, {
        headers: { accept: 'application/json' },
      });
      const body = res.ok
        ? '<html><body>products</body></html>'
        : '<html><body>fallback</body></html>';
      return new Response(body, {
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'public, max-age=60',
        },
      });
    },
  },
}));

class MapCache {
  readonly m = new Map<string, Response>();
  async match(k: string) {
    return this.m.get(k)?.clone();
  }
  async put(k: string, r: Response) {
    this.m.set(k, r);
  }
}
const cache = new MapCache();

beforeAll(() => {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.includes('/public/store/resolve'))
      return new Response(
        JSON.stringify({ data: { store: { id: 'store-1', status: 'active', settings: null } } }),
        { headers: { 'content-type': 'application/json' } }
      );
    return new Response(pageReadStatus === 200 ? '{"data":[]}' : '{"error":"busy"}', {
      status: pageReadStatus,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  (globalThis as unknown as { caches: { default: MapCache } }).caches = { default: cache };
});
afterEach(() => {
  cache.m.clear();
});
afterAll(() => {
  globalThis.fetch = realFetch;
  if (placeholder.created) rmSync(placeholder.dir, { recursive: true, force: true });
});
beforeEach(() => {
  pageReadStatus = 200;
});

async function visit(): Promise<{ html: string; waits: Promise<unknown>[] }> {
  const { default: worker } = (await import('../../apps/web/sentry-worker-entry')) as unknown as {
    default: { fetch(r: Request, env: unknown, ctx: unknown): Promise<Response> };
  };
  const waits: Promise<unknown>[] = [];
  const env = {
    STOREFRONT_HTML_EDGE_HOSTS: HOST,
    CF_VERSION_METADATA: { id: BUILD },
    NEXT_INC_CACHE_R2_BUCKET: { get: async () => null, put: async () => {} },
  };
  const res = await worker.fetch(
    new Request(`https://${HOST}/ar/products`, { headers: { accept: 'text/html' } }),
    env,
    { waitUntil: (p: Promise<unknown>) => void waits.push(p) }
  );
  const html = await res.text();
  await Promise.all(waits);
  return { html, waits };
}

describe('the Worker entry wraps every render in a completeness scope', () => {
  it('control: a page built from a good read is stored', async () => {
    pageReadStatus = 200;
    const { html } = await visit();
    expect(html).toContain('products');
    expect(cache.m.size).toBe(1);
  });

  it('a page built from a 503 read is served, and stored nowhere', async () => {
    pageReadStatus = 503;
    const { html } = await visit();
    expect(html).toContain('fallback');
    expect(cache.m.size).toBe(0);
  });
});
