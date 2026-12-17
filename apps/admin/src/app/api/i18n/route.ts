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

const catalogues = {
  ar: () => import('@/i18n/messages/ar.json').then(m => m.default as Record<string, unknown>),
  en: () => import('@/i18n/messages/en.json').then(m => m.default as Record<string, unknown>),
} as const;

export async function GET(request: Request) {
  const url = new URL(request.url);
  const locale = url.searchParams.get('l');
  const names = (url.searchParams.get('n') ?? '').split(',').filter(Boolean);
  if (!isLocale(locale) || names.length === 0 || names.length > MAX_NAMESPACES) {
    return Response.json({ error: 'bad request' }, { status: 400 });
  }
  // Explicit branch, not a lookup keyed by the query value.
  const all = await (locale === 'ar' ? catalogues.ar() : catalogues.en());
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
