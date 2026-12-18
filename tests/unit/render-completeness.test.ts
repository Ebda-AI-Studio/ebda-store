// Ruling RENDER-COMPLETE-1: a render that fell back is never stored by the demo cache, and an API read that fails hard marks it.
// (The store edge cache is tested on workerd: apps/api/workers-test/store-edge-incomplete-render.test.ts.)
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  carryCompleteness,
  markIncomplete,
  renderWasComplete,
  trackRender,
} from '../../apps/web/render-completeness';
import { serveDemoEdge, resetDemoVerdicts } from '../../apps/web/demo-edge-cache';
import { __resetForTests, installApiFetchForwarding } from '../../apps/web/ssr-client-address';

const D = 'https://storedemo.ebda.app';
const BUILD = 'aaaaaaaa-1111-4111-8111-111111111111';
const page = () => new Response('<html>x</html>', { headers: { 'content-type': 'text/html' } });
const fakeCache = () => {
  const m = new Map<string, Response>();
  return {
    m,
    match: async (k: RequestInfo | URL) => m.get(String(k))?.clone(),
    put: async (k: RequestInfo | URL, r: Response) => void m.set(String(k), r),
  };
};
const ctx = () => {
  const p: Promise<unknown>[] = [];
  return { waitUntil: (x: Promise<unknown>) => void p.push(x), settle: () => Promise.all(p) };
};
const req = () => new Request(`${D}/`, { headers: { accept: 'text/html' } });

describe('scope', () => {
  it('a render is complete until a fallback marks it, and a copy carries the verdict', async () => {
    const ok = await trackRender(async () => page());
    expect(renderWasComplete(ok)).toBe(true);
    const bad = await trackRender(async () => {
      setTimeout(markIncomplete, 0); // marked later than the head, from a timer
      return page();
    });
    await new Promise(r => setTimeout(r, 5));
    expect(renderWasComplete(bad)).toBe(false);
    expect(renderWasComplete(carryCompleteness(bad, new Response('copy')))).toBe(false);
  });
});

describe('demo edge cache', () => {
  it('stores a complete render and keeps nothing of one that fell back', async () => {
    resetDemoVerdicts();
    const cache = fakeCache();
    const c = ctx();
    const degraded = await serveDemoEdge(
      req(),
      c,
      () =>
        trackRender(async () => {
          markIncomplete();
          return page();
        }),
      async () => true,
      BUILD,
      cache
    );
    await degraded.text();
    await c.settle();
    expect(cache.m.size).toBe(0);

    const c2 = ctx();
    await serveDemoEdge(
      req(),
      c2,
      () => trackRender(async () => page()),
      async () => true,
      BUILD,
      cache
    );
    await c2.settle();
    expect(cache.m.size).toBe(1);
  });
});

describe('an API read that fails hard marks the render', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
    __resetForTests();
  });
  const run = async (answer: () => Promise<Response>) => {
    globalThis.fetch = vi.fn(answer) as unknown as typeof fetch;
    installApiFetchForwarding('https://api.example.test');
    const res = await trackRender(async () => {
      await globalThis.fetch('https://api.example.test/v1/x').catch(() => {});
      return page();
    }, true);
    return renderWasComplete(res);
  };
  it('503, 429 and a network error mark it; a 404 and a 200 do not', async () => {
    expect(await run(async () => new Response('', { status: 503 }))).toBe(false);
    __resetForTests();
    expect(await run(async () => new Response('', { status: 429 }))).toBe(false);
    __resetForTests();
    expect(
      await run(async () => {
        throw new Error('network');
      })
    ).toBe(false);
    __resetForTests();
    expect(await run(async () => new Response('', { status: 404 }))).toBe(true);
    __resetForTests();
    expect(await run(async () => new Response('{}', { status: 200 }))).toBe(true);
  });
});

describe('the read that fails is told apart from the read that recovers (review of #1529, findings 3 and 4)', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
    __resetForTests();
  });
  const U = 'https://api.example.test/v1/x';
  const render = async (answers: Array<() => Response | Promise<Response>>, read = true) => {
    const queue = [...answers];
    globalThis.fetch = vi.fn(async () => queue.shift()!()) as unknown as typeof fetch;
    installApiFetchForwarding('https://api.example.test');
    const res = await trackRender(async () => {
      for (let i = 0; i < answers.length; i++) {
        try {
          const r = await globalThis.fetch(U);
          if (read) await r.json();
        } catch {
          // the page falls back or retries, as the real callers do
        }
      }
      return page();
    }, true);
    return renderWasComplete(res);
  };
  const json = () =>
    new Response('{"ok":true}', { headers: { 'content-type': 'application/json' } });

  it('a 503 that the same read then recovers from leaves the page complete', async () => {
    expect(await render([() => new Response('', { status: 503 }), json])).toBe(true);
  });
  it('a 503 followed by another 503 does not', async () => {
    expect(
      await render([
        () => new Response('', { status: 503 }),
        () => new Response('', { status: 503 }),
      ])
    ).toBe(false);
  });
  it('a 503 of one read is not cleared by the success of another read', async () => {
    const queue = [() => new Response('', { status: 503 }), json];
    globalThis.fetch = vi.fn(async () => queue.shift()!()) as unknown as typeof fetch;
    installApiFetchForwarding('https://api.example.test');
    const res = await trackRender(async () => {
      await globalThis.fetch(`${U}/a`).catch(() => {});
      await (await globalThis.fetch(`${U}/b`)).json();
      return page();
    }, true);
    expect(renderWasComplete(res)).toBe(false);
  });
  it('a 200 whose body does not parse marks it (the callers fall back on the parse error)', async () => {
    expect(
      await render([
        () => new Response('<html>oops', { headers: { 'content-type': 'application/json' } }),
      ])
    ).toBe(false);
  });
  it('a 200 whose body breaks half way marks it', async () => {
    expect(
      await render([
        () =>
          new Response(
            new ReadableStream({
              start(c) {
                c.enqueue(new TextEncoder().encode('{"a":'));
                c.error(new Error('connection reset'));
              },
            }),
            { headers: { 'content-type': 'application/json' } }
          ),
      ])
    ).toBe(false);
  });
  it('a good 200 and a 404 stay complete, and a non-JSON answer is passed on untouched', async () => {
    expect(await render([json])).toBe(true);
    __resetForTests();
    expect(await render([() => new Response('{}', { status: 404 })])).toBe(true);
    __resetForTests();
    globalThis.fetch = vi.fn(
      async () => new Response('plain text', { headers: { 'content-type': 'text/plain' } })
    ) as unknown as typeof fetch;
    installApiFetchForwarding('https://api.example.test');
    const r = await globalThis.fetch(U);
    expect(await r.text()).toBe('plain text');
  });
});
