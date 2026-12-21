import { getCloudflareContext } from '@opennextjs/cloudflare';
import { isLocale } from '@/i18n/config';
import { I18N_VERSION, pickNamespaces } from '@/i18n/route-messages';

/**
 * The admin's texts, one slice at a time: `GET /api/i18n?l=ar&n=orders,products&v=<catalogue hash>`.
 * A soft navigation to a screen whose namespaces the page did not ship asks for them here
 * (src/i18n/AdminIntlProvider.tsx). Nothing in it is private (the same texts used to be inlined in every page), and
 * `v` is a hash of the catalogue files made at build time, so a slice is cacheable for good under its own URL.
 */
export const dynamic = 'force-dynamic';

const MAX_NAMESPACES = 60;

/**
 * The catalogues are read from the static asset `/i18n/<locale>.json` (a byte-for-byte copy of src/i18n/messages/<locale>.json made by
 * scripts/emit-i18n-assets.mjs at build time), NOT imported: importing them here put a second copy of both in the Worker bundle
 * (the route handlers and the page tree are separate bundles), about 250 KB gzip. Parsed once per isolate; a failure is not cached.
 *
 * The read goes through the Worker's own ASSETS binding and a fixed placeholder host. It never uses the request's Host or URL: a
 * crafted Host must not be able to point this read (and the per-isolate cache of its result) at another server.
 */
const loaded = new Map<'ar' | 'en', Promise<Record<string, unknown>>>();
async function readAsset(locale: 'ar' | 'en'): Promise<Response> {
  const path = `/i18n/${locale}.json`;
  try {
    const { env } = getCloudflareContext();
    return await (env as { ASSETS: { fetch(r: Request): Promise<Response> } }).ASSETS.fetch(
      new Request(`https://assets.local${path}`)
    );
  } catch (err) {
    // `next dev` has no Worker bindings: read the SOURCE catalogue the build copy is made from (so a dev server started without
    // the `predev` emit, e.g. `npx next dev` in the builder E2E, still has texts). Never in production.
    if (process.env.NODE_ENV !== 'development') throw err;
    const { readFile } = await import('node:fs/promises');
    return new Response(await readFile(`${process.cwd()}/src/i18n/messages/${locale}.json`));
  }
}
function catalogue(locale: 'ar' | 'en'): Promise<Record<string, unknown>> {
  const hit = loaded.get(locale);
  if (hit) return hit;
  const p = (async () => {
    const res = await readAsset(locale);
    if (!res.ok) throw new Error(`i18n catalogue asset ${locale}: HTTP ${res.status}`);
    return (await res.json()) as Record<string, unknown>;
  })();
  loaded.set(locale, p);
  p.catch(() => loaded.delete(locale));
  return p;
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const locale = url.searchParams.get('l');
  const names = (url.searchParams.get('n') ?? '').split(',').filter(Boolean);
  if (!isLocale(locale) || names.length === 0 || names.length > MAX_NAMESPACES) {
    return Response.json({ error: 'bad request' }, { status: 400 });
  }
  // Explicit branch, not a lookup keyed by the query value.
  let all: Record<string, unknown>;
  try {
    all = await catalogue(locale === 'ar' ? 'ar' : 'en');
  } catch {
    return Response.json(
      { error: 'catalogue unavailable' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } }
    );
  }
  // Own keys only: `constructor` / `__proto__` are "in" every object.
  const unknown = names.filter(n => !Object.prototype.hasOwnProperty.call(all, n));
  if (unknown.length > 0) return Response.json({ error: 'unknown namespace' }, { status: 404 });
  const asked = url.searchParams.get('v');
  // Content-addressed ONLY when the caller names this build's hash: any other value (a made-up one, or the page of
  // another build during a rollout) must not pin these texts under that URL for a year. No hash: a short cache.
  const cacheControl =
    asked === null
      ? 'public, max-age=300'
      : asked === I18N_VERSION
        ? 'public, max-age=31536000, immutable'
        : 'no-store';
  return Response.json(pickNamespaces(all, names), {
    // The client keeps the texts only when this is the hash it asked for.
    headers: { 'Cache-Control': cacheControl, 'x-i18n-version': I18N_VERSION },
  });
}
