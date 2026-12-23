import { describe, expect, it, vi } from 'vitest';

/** PW1: /sw.js is the real worker while the phone app is on, a kill-switch while it is off. */
const store = { current: {} as Record<string, unknown> };
vi.mock('../../lib/store-resolver', () => ({ getStore: async () => store.current }));

const { GET } = await import('./route');
const { KILL_SW, REAL_SW } = await import('../../lib/pwa/sw-source');
const body = async () => (await GET()).text();

describe('/sw.js route', () => {
  it('switch ON: the real worker (push handlers), not the kill-switch', async () => {
    store.current = { id: 's1', pwaEnabled: true, enabledFeatures: ['pwa'] };
    const t = await body();
    expect(t).toContain("addEventListener('push'");
    expect(t).not.toContain('unregister()');
  });

  it('switch OFF, never set, or feature off: kill-switch that clears caches, claims and unregisters', async () => {
    for (const s of [
      { id: 's1', pwaEnabled: false },
      { id: 's1' },
      { id: 's1', pwaEnabled: true, enabledFeatures: ['reviews'] },
    ]) {
      store.current = s;
      const t = await body();
      expect(t).toContain('skipWaiting()');
      expect(t).toContain('caches.delete');
      expect(t).toContain('clients.claim()');
      expect(t).toContain('self.registration.unregister()');
      expect(t).not.toContain("addEventListener('push'");
    }
  });

  it('is revalidated on every update check and served as JavaScript', async () => {
    const res = await GET();
    expect(res.headers.get('content-type')).toMatch(/javascript/);
    expect(res.headers.get('cache-control')).toMatch(/no-cache/);
  });

  it('both states answer 200 JavaScript, never cached, scope "/" (so a kill-switch is fetched on the next update check)', async () => {
    for (const s of [
      { id: 's1', pwaEnabled: true, enabledFeatures: ['pwa'] },
      { id: 's1', pwaEnabled: false },
    ]) {
      store.current = s;
      const res = await GET();
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toMatch(/^application\/javascript/);
      expect(res.headers.get('cache-control')).toBe('no-cache, max-age=0, must-revalidate');
      expect(res.headers.get('service-worker-allowed')).toBe('/');
    }
  });
});

/** Run a worker body against a fake worker scope; returns the listeners it registered and what its events did. */
function runWorker(source: string, language?: string) {
  const listeners = new Map<string, (e: unknown) => unknown>();
  const calls: string[] = [];
  const shown: Array<{ title: string; options: unknown }> = [];
  const self: Record<string, unknown> = {
    addEventListener: (type: string, fn: (e: unknown) => unknown) => listeners.set(type, fn),
    skipWaiting: () => calls.push('skipWaiting'),
    clients: { claim: async () => void calls.push('claim') },
    registration: {
      unregister: async () => void calls.push('unregister'),
      showNotification: async (title: string, options: unknown) =>
        void shown.push({ title, options }),
    },
    navigator: language ? { language } : undefined,
  };
  const caches = {
    keys: async () => ['a', 'b'],
    delete: async (k: string) => void calls.push(`delete:${k}`),
  };
  new Function('self', 'caches', source)(self, caches);
  return { listeners, calls, shown };
}
const push = (data: unknown) => ({
  data: { json: () => data, text: () => '' },
  waitUntil: (p: Promise<unknown>) => p,
});

describe('the worker bodies behave (PWA-OFF-KILLSWITCH-1)', () => {
  it('kill-switch: activate clears every cache, claims, then unregisters; it never shows a push', async () => {
    const w = runWorker(KILL_SW);
    w.listeners.get('install')!({});
    // activate hands its promise to waitUntil; capture it and await it
    let done: Promise<unknown> = Promise.resolve();
    w.listeners.get('activate')!({ waitUntil: (p: Promise<unknown>) => (done = p) });
    await done;
    expect(w.calls).toEqual(
      expect.arrayContaining(['skipWaiting', 'delete:a', 'delete:b', 'claim', 'unregister'])
    );
    expect(w.calls.indexOf('unregister')).toBeGreaterThan(w.calls.indexOf('claim'));
    expect(w.listeners.has('push')).toBe(false);
  });

  it("the real worker keeps main's behaviours: sync 'message' no-op, bilingual push by browser language, no unregister", async () => {
    const en = runWorker(REAL_SW, 'en-GB');
    expect(en.listeners.has('message')).toBe(true);
    expect(() => en.listeners.get('message')!({})).not.toThrow();
    const payload = {
      title: 'fallback',
      data: { i18n: { ar: { title: 'عنوان', body: 'نص' }, en: { title: 'Title', body: 'Body' } } },
    };
    await en.listeners.get('push')!(push(payload));
    expect(en.shown[0]).toMatchObject({ title: 'Title', options: { body: 'Body' } });
    const ar = runWorker(REAL_SW);
    await ar.listeners.get('push')!(push(payload));
    expect(ar.shown[0]).toMatchObject({ title: 'عنوان', options: { body: 'نص' } });
    const plain = runWorker(REAL_SW, 'en');
    await plain.listeners.get('push')!(push({ title: 'T', body: 'B' }));
    expect(plain.shown[0]).toMatchObject({ title: 'T', options: { body: 'B' } });
    let done: Promise<unknown> = Promise.resolve();
    en.listeners.get('activate')!({ waitUntil: (p: Promise<unknown>) => (done = p) });
    await done;
    expect(en.calls).not.toContain('unregister');
    expect(en.listeners.has('notificationclick')).toBe(true);
  });
});

/** Question 125 (GROUP-A-1222): a shopper with no internet reads a short notice. Nothing is cached. */
describe('/sw.js no-internet notice', () => {
  const answer = async (url: string, mode = 'navigate', method = 'GET', online = false) => {
    let fetched: ((e: unknown) => void) | undefined;
    const self = {
      addEventListener: (type: string, fn: (e: unknown) => void) => {
        if (type === 'fetch') fetched = fn;
      },
      skipWaiting: () => undefined,
      clients: {},
    };
    const net = async () => {
      if (!online) throw new TypeError('Failed to fetch');
      return new Response('page');
    };
    new Function('self', 'fetch', 'caches', await body())(self, net, {});
    let responded: Promise<Response> | undefined;
    fetched?.({
      request: { url, mode, method },
      respondWith: (p: Promise<Response>) => (responded = p),
    });
    return { listens: !!fetched, response: responded && (await responded) };
  };
  const on = { id: 's1', pwaEnabled: true, enabledFeatures: ['pwa'] };

  it('a page opened with no internet shows the notice in the page language', async () => {
    store.current = on;
    const ar = (await answer('https://shop.example/ar/products')).response!;
    expect(await ar.text()).toContain('مفيش اتصال بالإنترنت');
    expect(ar.headers.get('cache-control')).toBe('no-store');
    const en = (await answer('https://shop.example/en/products')).response!;
    expect(await en.text()).toContain('You have no internet connection');
  });

  it('with internet the page is the network answer; a form post or a file is left alone', async () => {
    store.current = on;
    const live = await answer('https://shop.example/ar', 'navigate', 'GET', true);
    expect(await live.response!.text()).toBe('page');
    expect((await answer('https://shop.example/ar', 'navigate', 'POST')).response).toBeUndefined();
    expect((await answer('https://shop.example/a.js', 'no-cors')).response).toBeUndefined();
  });

  it('a page with no language in its address answers in the shop default', async () => {
    store.current = { ...on, settings: { defaultLanguage: 'en' } };
    const home = await (await answer('https://shop.example/')).response!.text();
    expect(home).toContain('You have no internet connection');
    const ar = await (await answer('https://shop.example/ar')).response!.text();
    expect(ar).toContain('مفيش اتصال بالإنترنت');
    store.current = on;
    const unset = await (await answer('https://shop.example/')).response!.text();
    expect(unset).toContain('مفيش اتصال بالإنترنت');
  });

  it('the notice carries the shop name in the page language, never as markup', async () => {
    store.current = { ...on, name: 'Nour <b>"A"</b>', nameAr: 'أتيليه نور' };
    const ar = await (await answer('https://shop.example/ar')).response!.text();
    expect(ar).toContain('<h1 style="margin:0 0 12px;font-size:24px">أتيليه نور</h1>');
    const en = await (await answer('https://shop.example/en')).response!.text();
    expect(en).toContain('Nour &#60;b&#62;&#34;A&#34;&#60;/b&#62;');
    expect(en).not.toContain('<b>');
  });

  it('a shop that switched it off gets no fetch listener', async () => {
    store.current = { ...on, pwaSettings: { offlineEnabled: false } };
    expect((await answer('https://shop.example/ar')).listens).toBe(false);
  });
});
