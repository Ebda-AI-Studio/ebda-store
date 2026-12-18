// Review of #1529 (fourth, finding 1): the API fetch wrapper must never buffer or fail a shopper WRITE relayed by
// app/api/v1/[...path]/route.ts. A cart add that succeeded and whose answer then breaks must behave exactly as on main.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { POST, GET } from '../../apps/web/src/app/api/v1/[...path]/route';
import { UPSTREAM_API_URL } from '../../apps/web/src/lib/api';
import { deliverAdd } from '../../apps/web/src/contexts/cart-pending';
import {
  renderWasComplete,
  shouldWatchReads,
  trackRender,
} from '../../apps/web/render-completeness';
import { __resetForTests, installApiFetchForwarding } from '../../apps/web/ssr-client-address';

const API = new URL(UPSTREAM_API_URL).origin;
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  __resetForTests();
});

/** An API answer whose headers arrive (200, JSON) and whose body then breaks. */
const brokenAfterHeaders = () =>
  new Response(
    new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode('{"success":true,"data":{"cart":'));
        c.error(new Error('connection reset'));
      },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } }
  );

function install() {
  globalThis.fetch = vi.fn(async () => brokenAfterHeaders()) as unknown as typeof fetch;
  installApiFetchForwarding(API);
}
const relayed = (method: 'POST' | 'GET', path: string[], headers: Record<string, string> = {}) => {
  const req = new Request(`https://shop.example/api/v1/${path.join('/')}`, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: method === 'POST' ? '{}' : undefined,
  });
  // as the Worker entry does: every origin request runs in a render scope
  return trackRender(
    () => (method === 'POST' ? POST : GET)(req, { params: Promise.resolve({ path }) }),
    shouldWatchReads(req)
  );
};

describe('a relayed shopper write whose answer breaks after the headers behaves as on main', () => {
  it('cart add: the relay passes the stream on, the client sees a network error and finds the line in the cart', async () => {
    install();
    let status = 0;
    const outcome = await deliverAdd<{ lines: number[] }>({
      send: async () => {
        const res = await relayed('POST', ['stores', 's1', 'cart', 'items']);
        status = res.status;
        return (await res.json()) as never; // the broken body throws here, as it does in the browser
      },
      readCart: async () => ({ success: true, data: { cart: { lines: [1] } } }) as never,
      holds: cart => cart.lines.length > 0,
    });
    expect(status).toBe(200); // not the relay's own 502
    expect(outcome.is).toBe('landed');
  });

  it.each([
    ['an order', ['stores', 's1', 'orders']],
    ['a sign-in', ['auth', 'login']],
    ['a payment', ['stores', 's1', 'payments', 'pay']],
  ])('%s: the relay answers with the upstream status, never its own 502', async (_n, path) => {
    install();
    const res = await relayed('POST', path);
    expect(res.status).toBe(200);
    await expect(res.text()).rejects.toThrow('connection reset');
  });

  it('a relayed GET is not watched either (it is not a page render)', async () => {
    install();
    const res = await relayed('GET', ['stores', 's1', 'cart'], { accept: '*/*' });
    expect(res.status).toBe(200);
    await expect(res.text()).rejects.toThrow('connection reset');
  });

  it('the wrapper leaves a non-GET call inside a watched scope untouched and unmarked', async () => {
    install();
    const res = await trackRender(async () => {
      const r = await globalThis.fetch(`${API}/api/v1/stores/s1/cart/items`, { method: 'POST' });
      expect(r.status).toBe(200);
      return new Response('<html>page</html>');
    }, true);
    expect(renderWasComplete(res)).toBe(true);
  });

  it('a GET made by a page render is still watched (its broken body marks the page)', async () => {
    install();
    const res = await trackRender(async () => {
      await globalThis.fetch(`${API}/api/v1/public/x`).catch(() => {});
      return new Response('<html>page</html>');
    }, true);
    expect(renderWasComplete(res)).toBe(false);
  });
});

describe('which requests are watched', () => {
  const r = (path: string, accept: string, method = 'GET') =>
    new Request(`https://shop.example${path}`, { method, headers: { accept } });
  it('only page navigations: a GET that accepts HTML, outside /api, /_next and /q', () => {
    expect(shouldWatchReads(r('/ar/products', 'text/html,application/xhtml+xml'))).toBe(true);
    expect(shouldWatchReads(r('/api/v1/stores/s1/cart', 'application/json'))).toBe(false);
    expect(shouldWatchReads(r('/api/v1/x', 'text/html'))).toBe(false);
    expect(shouldWatchReads(r('/_next/data/x.json', 'text/html'))).toBe(false);
    expect(shouldWatchReads(r('/q/abc', 'text/html'))).toBe(false);
    expect(shouldWatchReads(r('/ar/checkout', 'text/html', 'POST'))).toBe(false);
    // the edge caches also store a page asked for with `*/*`, an empty value or no header: those are watched too
    expect(shouldWatchReads(r('/ar/products', '*/*'))).toBe(true);
    expect(shouldWatchReads(r('/ar/products', 'application/json'))).toBe(false);
  });
});

describe('the relay never goes through the watcher', () => {
  it('route.ts imports neither the completeness module nor the wrapper, and the wrapper watches only GET/HEAD', () => {
    const route = readFileSync(
      join(__dirname, '../../apps/web/src/app/api/v1/[...path]/route.ts'),
      'utf8'
    );
    expect(route).not.toMatch(/render-completeness|ssr-client-address|watchApiRead|readJsonBody/);
    const wrapper = readFileSync(join(__dirname, '../../apps/web/ssr-client-address.ts'), 'utf8');
    expect(wrapper).toMatch(/GET|HEAD/);
    expect(wrapper).toMatch(/watchingReads\(\)/);
  });
});
