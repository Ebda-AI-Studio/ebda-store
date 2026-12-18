/**
 * Shared by the Worker's two HTML edge caches (demo-edge-cache.ts, store-edge-cache.ts): the storefront language
 * cookie on a `/ar|/en` URL (Rulings LOCALE-PATHS-1, STORE-EDGE-2).
 *
 * On a `/ar|/en` path the URL decides the language; the render ignores the `ebda-language` cookie, and the middleware
 * only WRITES it (to the URL's locale) when the visitor's cookie differs, so unprefixed pages (cart, checkout) match.
 * A first visitor has no cookie, so every first render carries that Set-Cookie, and a cache that refuses any Set-Cookie
 * never stores the page a viral spike is made of (measured on storedemo.ebda.app/ar, 2026-11-09: 2.95 s cookie-less, a
 * HIT only with the cookie). So: the one cookie that equals the URL's locale is allowed, stripped from the stored copy,
 * and re-issued to each visitor whose cookie differs. Any other Set-Cookie still refuses storage.
 */
import { LANG_COOKIE, hasNewLangCookie } from './src/lib/cookie-names';

const LOCALE_PREFIX = /^\/(ar|en)(?=\/|$)/;
const LANG_COOKIE_MAX_AGE = 31536000;

export type UrlLocale = 'ar' | 'en' | null;

/**
 * A document request: `Accept` names text/html, is the any-type wildcard, or is absent (link-preview and social crawlers, curl, many bots;
 * the viral first wave of a shared link). An RSC, prefetch or action request is refused by its own headers first, and
 * only a `text/html` RESPONSE is ever stored, so a non-HTML answer cannot enter the cache this way (Ruling STORE-EDGE-3).
 */
export function acceptsHtmlDocument(accept: string | null): boolean {
  if (accept === null || accept.trim() === '' || accept.trim() === '*/*') return true;
  return accept.includes('text/html');
}

/** The `ar|en` a path starts with, or null. */
export function urlLocaleOf(path: string): UrlLocale {
  const m = LOCALE_PREFIX.exec(path);
  return m ? (m[1] as 'ar' | 'en') : null;
}

/** The Set-Cookie the middleware writes on a `/ar|/en` path (middleware.ts, same attributes). */
export function langCookie(locale: 'ar' | 'en'): string {
  return `${LANG_COOKIE}=${locale}; Path=/; Max-Age=${LANG_COOKIE_MAX_AGE}; Secure; SameSite=lax`;
}

function setCookiesOf(res: Response): string[] {
  const h = res.headers as Headers & { getSetCookie?: () => string[] };
  if (typeof h.getSetCookie === 'function') return h.getSetCookie();
  const one = res.headers.get('set-cookie');
  return one === null ? [] : [one];
}

/** A clean 200 HTML document, with no Set-Cookie but the URL-locale language cookie. */
export function isStorableHtml(res: Response, urlLocale: UrlLocale): boolean {
  if (res.status !== 200 || !(res.headers.get('content-type') ?? '').includes('text/html'))
    return false;
  const cookies = setCookiesOf(res);
  if (cookies.length === 0) return true;
  // A comma-joined header (`a=1; ..., b=2`) hides a second cookie; an Expires date (`Tue, 09 Nov`) does not match.
  return (
    urlLocale !== null &&
    cookies.every(c => c.startsWith(`${LANG_COOKIE}=${urlLocale};`) && !/,\s*[^;=\s]+=/.test(c))
  );
}

/**
 * Next's OWN Cache-Control for every dynamic page (the root layout reads cookies and headers): `private, no-cache, no-store,
 * max-age=0, must-revalidate`. Every storefront page leaves the origin with it (measured on a production build), so it says
 * nothing about THIS page and must not count as "the page asked not to be stored".
 */
function isNextDynamicDefault(directives: string[]): boolean {
  return (
    directives.includes('private') &&
    directives.includes('no-cache') &&
    directives.includes('no-store') &&
    directives.includes('max-age=0') &&
    directives.includes('must-revalidate')
  );
}

/**
 * The page ITSELF asked not to be shared: its Cache-Control (set by the app, e.g. `private, no-store` on the guest order link,
 * a builder canvas or a demo look) has `private` or `no-store`, and it is not just Next's default for a dynamic page. The store
 * edge cache never stores such a response. (The demo layer is unaffected: it caches look previews, which carry this header on
 * purpose and are re-keyed by look.)
 */
export function isExplicitlyUncacheable(res: Response): boolean {
  const directives = (res.headers.get('cache-control') ?? '')
    .toLowerCase()
    .split(',')
    .map(d => d.trim())
    .filter(Boolean);
  if (isNextDynamicDefault(directives)) return false;
  return directives.includes('private') || directives.includes('no-store');
}

/** On a SHARED copy: no stored cookie ever, and the URL's language re-issued when the visitor's cookie differs. */
export function reissueLangCookie(out: Response, request: Request, urlLocale: UrlLocale): void {
  out.headers.delete('set-cookie');
  if (!urlLocale) return;
  // Only the NEW cookie counts as "has": a visitor who carries only the old name is given the new one.
  if (!hasNewLangCookie(request.headers.get('cookie'), urlLocale))
    out.headers.append('set-cookie', langCookie(urlLocale));
}
