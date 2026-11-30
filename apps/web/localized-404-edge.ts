/**
 * Ruling LOCALIZED-404-EDGE-1: a `notFound()` thrown from a page (`/en/products/<unknown>`, a blog post, any dynamic
 * route) is answered with the localized not-found page, not Next's bare error shell.
 *
 * WHY: Next 16 answers a `notFound()` thrown inside a page with status 404 and `<html id="__next_error__">`: no `lang`,
 * no `dir`, an empty body (the not-found UI only exists in the flight payload and appears after hydration). Reproduced on
 * a plain Next 16.2 and 16.4 app with no layout, no middleware and React 18 and 19, so it is the framework's error
 * recovery path, not a missing `not-found.tsx` (the product segment's own file makes no difference). An UNKNOWN URL
 * (`/en/does-not-exist`) never throws: Next renders `/_not-found` as a page, which is why #1179 could fix only that path.
 * A crawler, a link preview or a visitor without JavaScript sees the empty shell, in the wrong language for a screen reader.
 *
 * FIX: when the origin answers a GET/HEAD page request with 404 and that shell, ask the same origin for an unknown URL under
 * the same language prefix (`/en/<marker>`) and return THAT page with status 404. The marker path is not a route, so Next
 * renders the existing localized not-found (root `not-found.tsx`, the store theme, `<html lang dir>`) exactly as for any
 * unknown page: no new markup. Same host, cookies and headers go through, so the store, theme and language agree. Anything
 * else (not 404, not HTML, not the shell, the marker request failing) returns the origin's answer untouched.
 * Cost: one extra render per shell 404 (a 404 is rare and already cheap: no product fetch happens for the marker path).
 */

/** Not a route: Next renders `/_not-found` for it. Kept out of every sitemap and never linked. */
const NOT_FOUND_MARKER = 'ebda-not-found-marker';

const SHELL = '<html id="__next_error__"';
const PREFIX = /^\/(ar|en)(?=\/|$)/;

/** Whether the path already is the marker request (never recurse). */
function isMarkerPath(pathname: string): boolean {
  return pathname.endsWith(`/${NOT_FOUND_MARKER}`);
}

/** Request headers that would make the marker answer a 304/206 instead of the page. */
const DROP = ['if-none-match', 'if-modified-since', 'range', 'content-length'];

function markerRequest(request: Request): Request {
  const url = new URL(request.url);
  const lang = PREFIX.exec(url.pathname)?.[1];
  url.pathname = `${lang ? `/${lang}` : ''}/${NOT_FOUND_MARKER}`;
  url.search = '';
  const headers = new Headers(request.headers);
  for (const h of DROP) headers.delete(h);
  return new Request(url.toString(), { method: 'GET', headers });
}

function isHtml(res: Response): boolean {
  return (res.headers.get('content-type') ?? '').toLowerCase().includes('text/html');
}

export async function withLocalized404(
  request: Request,
  res: Response,
  origin: (r: Request) => Promise<Response>
): Promise<Response> {
  if (res.status !== 404 || !isHtml(res)) return res;
  if (request.method !== 'GET' && request.method !== 'HEAD') return res;
  if (isMarkerPath(new URL(request.url).pathname)) return res;

  // Only a 404 body is read, and a 404 page is small; the text is handed back unchanged when it is not the shell.
  const body = await res.text();
  const passthrough = () => new Response(body, { status: res.status, headers: res.headers });
  if (!body.startsWith(`<!DOCTYPE html>${SHELL}`) && !body.startsWith(SHELL)) return passthrough();

  try {
    const page = await origin(markerRequest(request));
    if (page.status !== 404 || !isHtml(page)) return passthrough();
    const text = await page.text();
    if (text.includes(SHELL)) return passthrough();
    const headers = new Headers(page.headers);
    // Headers of a DIFFERENT url's render: no validators, no length, and never a shared-cache lifetime, so nothing can
    // store this 404 as the page of the requested URL (a product created later must not stay a 404).
    for (const h of ['content-length', 'etag', 'last-modified']) headers.delete(h);
    headers.set('cache-control', 'private, no-store');
    return new Response(request.method === 'HEAD' ? null : text, { status: 404, headers });
  } catch {
    return passthrough();
  }
}
