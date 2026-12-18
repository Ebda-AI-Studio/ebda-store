import { CORE_NAMESPACES, ROUTE_NAMESPACES } from './route-namespaces.generated';

/**
 * Which text namespaces a URL needs. The data is generated from the import graph
 * (apps/admin/scripts/i18n-route-namespaces.ts); this file only matches a pathname to it. Pure: the server layout
 * uses it to pick what goes into the HTML, the client provider uses it to know what to fetch after a soft navigation.
 */

/** Pseudo-route for a URL no page matches (the 404 page, an error boundary): the root special files' texts. */
// pq-allow(unused-export): imported by tests/unit/admin-i18n-route-namespaces.test.ts
export const UNMATCHED_ROUTE = '/*';

/** Cache key for the catalogue slices (a hash of ar.json + en.json set at build time, see next.config.js). */
export const I18N_VERSION: string = process.env.NEXT_PUBLIC_I18N_VERSION ?? 'dev';

interface Compiled {
  key: string;
  segments: string[];
}

const isDynamic = (s: string) => s.startsWith('[') && s.endsWith(']');

/** Static segments rank before dynamic ones at the first position where two patterns differ. */
function bySpecificity(a: Compiled, b: Compiled): number {
  const n = Math.max(a.segments.length, b.segments.length);
  for (let i = 0; i < n; i++) {
    const x = a.segments[i];
    const y = b.segments[i];
    if (x === undefined || y === undefined) return a.segments.length - b.segments.length;
    if (isDynamic(x) !== isDynamic(y)) return isDynamic(x) ? 1 : -1;
  }
  return a.key.localeCompare(b.key);
}

const split = (p: string) => p.split('/').filter(Boolean);

const isPrefixKey = (k: string) => k !== UNMATCHED_ROUTE && k.endsWith('/*');

const TABLE: Compiled[] = Object.keys(ROUTE_NAMESPACES)
  .filter(k => k !== UNMATCHED_ROUTE && !isPrefixKey(k))
  .map(key => ({ key, segments: split(key) }))
  .sort(bySpecificity);

/**
 * Area rows (`/stores/[id]/*`): the texts of the layouts around a page that only redirects, and of any address under that
 * area that no page matches. The longest area wins. A page's own row always wins over an area row.
 */
const AREAS: Compiled[] = Object.keys(ROUTE_NAMESPACES)
  .filter(isPrefixKey)
  .map(key => ({ key, segments: split(key.slice(0, -2)) }))
  .sort((a, b) => b.segments.length - a.segments.length);

/** The route pattern a pathname belongs to, or null when no page matches. */
// pq-allow(unused-export): test seam, imported by tests/unit/admin-i18n-route-namespaces.test.ts
export function routeKeyFor(pathname: string): string | null {
  const segs = split(pathname.split(/[?#]/)[0] ?? '');
  for (const c of TABLE) {
    if (c.segments.length !== segs.length) continue;
    if (c.segments.every((s, i) => isDynamic(s) || s === segs[i])) return c.key;
  }
  for (const a of AREAS) {
    if (segs.length <= a.segments.length) continue;
    if (a.segments.every((s, i) => isDynamic(s) || s === segs[i])) return a.key;
  }
  return null;
}

/** Every namespace a page at `pathname` renders: the core set plus the route's own. */
export function namespacesFor(pathname: string): string[] {
  const key = routeKeyFor(pathname);
  const extra = ROUTE_NAMESPACES[key ?? UNMATCHED_ROUTE] ?? [];
  return [...new Set([...CORE_NAMESPACES, ...extra])];
}

/** The slice of a catalogue holding only `namespaces` (ones the catalogue lacks are skipped). */
/**
 * The URL for a full page load of the target page: a same-origin path plus its query string. A path that starts with
 * `//` or carries a backslash could name another origin, so it falls back to the root.
 */
// pq-allow(unused-export): imported by the admin-intl-provider test
export function sameOriginTarget(pathname: string, search: string): string {
  const safe = pathname.startsWith('/') && !pathname.startsWith('//') && !pathname.includes('\\');
  const query = search === '' ? '' : search.startsWith('?') ? search : `?${search}`;
  return `${safe ? pathname : '/'}${query}`;
}

export function pickNamespaces(
  messages: Record<string, unknown>,
  namespaces: readonly string[]
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const n of namespaces) {
    if (Object.prototype.hasOwnProperty.call(messages, n)) out[n] = messages[n];
  }
  return out;
}
