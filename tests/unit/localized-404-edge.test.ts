/**
 * Ruling LOCALIZED-404-EDGE-1: a notFound() thrown from a dynamic page is answered with the localized not-found page.
 * Measured 2026-11-30 on a merchant custom domain after #1179: `/en/does-not-exist-xyz` was a localized 404 but
 * `/en/products/nope-xyz` was `<html id="__next_error__">` with no lang, no dir and an empty body. Reproduced locally on
 * Next 16 (dev server, mock API): every page-thrown notFound() gives the shell, an unknown URL gives the page.
 *
 * The origin below behaves like that Next: the marker (unknown) path renders the localized page, every dynamic miss is the shell.
 */
import { describe, it, expect } from 'vitest';
import { withLocalized404 } from '../../apps/web/localized-404-edge';

const NOT_FOUND_MARKER = 'ebda-not-found-marker';
const SHELL =
  '<!DOCTYPE html><html id="__next_error__"><head><meta charSet="utf-8"/></head><body><div hidden=""></div></body></html>';

function page(lang: 'ar' | 'en') {
  return `<!DOCTYPE html><html lang="${lang}" dir="${lang === 'ar' ? 'rtl' : 'ltr'}"><head></head><body><main>${
    lang === 'ar' ? 'هذه الصفحة غير متاحة' : 'This page is not available'
  }</main></body></html>`;
}

const html = { 'content-type': 'text/html; charset=utf-8' };
const seen: Request[] = [];

/** A Next-like origin: marker path = localized 404 page; any other `/…/<dynamic>/<slug>` miss = the error shell. */
async function nextLike(r: Request): Promise<Response> {
  seen.push(r);
  const { pathname } = new URL(r.url);
  const lang = pathname.startsWith('/ar') ? 'ar' : 'en';
  if (pathname.endsWith(`/${NOT_FOUND_MARKER}`)) {
    return new Response(page(lang), {
      status: 404,
      headers: { ...html, 'x-from': 'marker', 'cache-control': 'public, s-maxage=60', etag: '"m"' },
    });
  }
  return new Response(SHELL, { status: 404, headers: html });
}

const get = (url: string, init: RequestInit = {}) => new Request(url, init);
const run = (req: Request, origin = nextLike) =>
  nextLike(req).then(res => withLocalized404(req, res, origin));

const ROUTES = [
  'products/nope-xyz',
  'categories/nope-xyz',
  'collections/nope-xyz',
  'blog/nope-xyz',
  'p/nope-xyz',
  'orders/track/nope-xyz',
  'o/nope-token',
];

describe('localized 404 for a thrown notFound()', () => {
  for (const lang of ['ar', 'en'] as const) {
    for (const route of ROUTES) {
      it(`/${lang}/${route}: 404, html lang/dir of the URL language, localized non-empty body`, async () => {
        const res = await run(get(`https://shop.example/${lang}/${route}`));
        const body = await res.text();
        expect(res.status).toBe(404);
        expect(body).not.toContain('__next_error__');
        expect(body).toContain(`<html lang="${lang}" dir="${lang === 'ar' ? 'rtl' : 'ltr'}"`);
        expect(body).toContain(
          lang === 'ar' ? 'هذه الصفحة غير متاحة' : 'This page is not available'
        );
      });
    }
  }

  it('the same on a <slug>.ebda.app store host (host untouched)', async () => {
    seen.length = 0;
    const res = await run(get('https://demo.ebda.app/ar/products/nope-xyz'));
    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(res.headers.get('etag')).toBeNull();
    expect(await res.text()).toContain('lang="ar" dir="rtl"');
    expect(new URL(seen[seen.length - 1].url).host).toBe('demo.ebda.app');
  });

  it('an unprefixed store keeps the unprefixed marker (its language comes from cookie / store default)', async () => {
    seen.length = 0;
    const res = await run(get('https://shop.example/products/nope-xyz?utm=1'));
    expect(res.status).toBe(404);
    const marker = seen[seen.length - 1];
    expect(new URL(marker.url).pathname).toBe(`/${NOT_FOUND_MARKER}`);
    expect(new URL(marker.url).search).toBe('');
  });

  it('forwards cookies and drops conditional headers, always as a GET', async () => {
    seen.length = 0;
    await run(
      get('https://s.example/en/products/x', {
        headers: { cookie: 'force-language=en', 'if-none-match': '"a"', range: 'bytes=0-9' },
      })
    );
    const m = seen[seen.length - 1];
    expect(m.method).toBe('GET');
    expect(m.headers.get('cookie')).toBe('force-language=en');
    expect(m.headers.get('if-none-match')).toBeNull();
    expect(m.headers.get('range')).toBeNull();
  });

  it('a HEAD request gets the 404 and its headers with no body', async () => {
    const res = await run(get('https://s.example/en/products/x', { method: 'HEAD' }));
    expect(res.status).toBe(404);
    expect(res.headers.get('x-from')).toBe('marker');
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(await res.text()).toBe('');
  });

  it('leaves everything that is not a shell 404 untouched', async () => {
    const ok = new Response('<html lang="en"><body>ok</body></html>', {
      status: 200,
      headers: html,
    });
    const out = await withLocalized404(get('https://s.example/en/products/x'), ok, nextLike);
    expect([out.status, await out.text()]).toEqual([200, '<html lang="en"><body>ok</body></html>']);

    const json = new Response('{"e":1}', {
      status: 404,
      headers: { 'content-type': 'application/json' },
    });
    expect((await withLocalized404(get('https://s.example/api/x'), json, nextLike)).status).toBe(
      404
    );

    const real404 = new Response(page('en'), { status: 404, headers: html });
    const same = await withLocalized404(get('https://s.example/en/nope'), real404, async () => {
      throw new Error('must not re-render a page that already is the localized 404');
    });
    expect(await same.text()).toBe(page('en'));

    const post = await withLocalized404(
      get('https://s.example/en/products/x', { method: 'POST' }),
      new Response(SHELL, { status: 404, headers: html }),
      nextLike
    );
    expect(await post.text()).toBe(SHELL);
  });

  it('never loops: the marker answering the shell, throwing or not 404 returns the original shell', async () => {
    const req = get('https://s.example/en/products/x');
    const shell = () => new Response(SHELL, { status: 404, headers: html });
    for (const origin of [
      async () => shell(),
      async () => {
        throw new Error('origin down');
      },
      async () => new Response('x', { status: 500, headers: html }),
    ]) {
      const out = await withLocalized404(req, shell(), origin);
      expect([out.status, await out.text()]).toEqual([404, SHELL]);
    }
    const marker = get(`https://s.example/en/${NOT_FOUND_MARKER}`);
    const out = await withLocalized404(marker, shell(), async () => {
      throw new Error('no recursion on the marker path');
    });
    expect(await out.text()).toBe(SHELL);
  });
  it('streams a real 404 page on: only the first chunk is read before the answer, the rest stays unread', async () => {
    const enc = new TextEncoder();
    const chunks = [page('en').slice(0, 70), page('en').slice(70, 90), page('en').slice(90)];
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        if (pulled < chunks.length) c.enqueue(enc.encode(chunks[pulled++]));
        else c.close();
      },
    });
    const real = new Response(body, { status: 404, headers: html });
    const out = await withLocalized404(get('https://s.example/en/nope'), real, async () => {
      throw new Error('must not re-render a page that already is the localized 404');
    });
    expect(pulled).toBeLessThanOrEqual(2); // the peek, plus at most the stream's own read-ahead
    expect(out.status).toBe(404);
    expect(await out.text()).toBe(page('en'));
  });

  it('finds the shell even when its first bytes arrive in tiny chunks', async () => {
    const enc = new TextEncoder();
    const parts = SHELL.match(/.{1,9}/g) ?? [];
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        for (const p of parts) c.enqueue(enc.encode(p));
        c.close();
      },
    });
    const req = get('https://s.example/ar/products/x');
    const out = await withLocalized404(
      req,
      new Response(body, { status: 404, headers: html }),
      nextLike
    );
    expect(await out.text()).toContain('lang="ar" dir="rtl"');
  });
});
