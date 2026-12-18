/**
 * Client-side holder of the admin's text namespaces, per language. Seeded from what the server rendered into the page,
 * extended by `ensureNamespaces` when a soft navigation needs more. Module state is per browser tab only: the provider
 * never touches it on the server, so nothing is shared between requests.
 */

type Catalogue = Record<string, unknown>;

const loaded = new Map<string, Catalogue>();
const inflight = new Map<string, Promise<void>>();

/**
 * The catalogue for `locale` with `seed` merged in. The returned object is stable while nothing new arrives, so React
 * context consumers do not re-render on every provider render.
 */
export function catalogueFor(locale: string, seed: Catalogue): Catalogue {
  const current = loaded.get(locale);
  const fresh = Object.keys(seed).filter(k => !current || !(k in current));
  if (current && fresh.length === 0) return current;
  const next = { ...(current ?? {}), ...seed };
  loaded.set(locale, next);
  return next;
}

export function missingNamespaces(locale: string, needed: readonly string[]): string[] {
  const current = loaded.get(locale);
  return needed.filter(n => !current || !(n in current));
}

/** How long a texts request may take before it counts as failed (a stalled connection, not a slow one). */
// pq-allow(unused-export): test seam, imported by the message-store tests
export const TEXTS_TIMEOUT_MS = 10_000;

const failed = new Map<string, Error>();
const requestKey = (locale: string, namespaces: readonly string[]) =>
  `${locale}|${[...namespaces].sort().join(',')}`;

/**
 * Fetch `namespaces` for `locale` once; concurrent callers share the request. The promise never rejects (a render that
 * throws a rejecting promise would retry forever): a failure is recorded and `takeFailure` hands it to the next render.
 */
export function ensureNamespaces(
  locale: string,
  namespaces: readonly string[],
  version: string,
  doFetch: typeof fetch = fetch
): Promise<void> {
  const names = [...namespaces].sort();
  const key = requestKey(locale, names);
  const existing = inflight.get(key);
  if (existing) return existing;
  failed.delete(key); // a failure of an earlier request is not this one's
  const url = `/api/i18n?l=${encodeURIComponent(locale)}&n=${encodeURIComponent(names.join(','))}&v=${encodeURIComponent(version)}`;
  // A request that never answers must end: it would hold the prefetch slot (and so all prefetching in this tab) forever, and a
  // navigation waiting on it would stay on the old screen. The abort covers the body too.
  const limit = new AbortController();
  const timer = setTimeout(() => limit.abort(), TEXTS_TIMEOUT_MS);
  const p = doFetch(url, { credentials: 'same-origin', signal: limit.signal })
    .then(async res => {
      if (!res.ok) throw new Error(`texts ${res.status}`);
      // A server of another build (a deploy rolling out, a rollback, an old tab) may hold older or newer texts than
      // this page was built with: keep nothing, the provider then loads the page from the server instead.
      if (res.headers.get('x-i18n-version') !== version)
        throw new Error('texts from another build');
      const body = (await res.json()) as Catalogue;
      loaded.set(locale, { ...(loaded.get(locale) ?? {}), ...body });
    })
    .catch(err => {
      failed.set(key, err instanceof Error ? err : new Error(String(err)));
    })
    .finally(() => {
      clearTimeout(timer);
      inflight.delete(key);
    });
  inflight.set(key, p);
  return p;
}

/** The error of a finished fetch for exactly these namespaces, once (so a later attempt starts clean). */
export function takeFailure(locale: string, namespaces: readonly string[]): Error | null {
  const key = requestKey(locale, namespaces);
  const err = failed.get(key) ?? null;
  failed.delete(key);
  return err;
}

let fullLoad = false;
/** A full page load of the target was started after a failed text fetch: nothing may fetch again until it lands. */
export const fullLoadStarted = () => fullLoad;
export const markFullLoad = () => {
  fullLoad = true;
};

let wanted: string | null = null;
/** The page the merchant is going to (or is on) right now; the last render says it. */
export const setWantedTarget = (target: string) => {
  wanted = target;
};
export const isWantedTarget = (target: string) => wanted === target;

let prefetching = false;
const prefetchTried = new Set<string>();
/**
 * Fetch texts on link intent (hover, focus, touch start). Adds no load: at most one such request at a time, each area tried
 * once per tab, only texts that are missing, and it is silent on failure (the real navigation then asks for itself).
 */
export function prefetchNamespaces(
  area: string,
  locale: string,
  namespaces: readonly string[],
  version: string,
  doFetch?: typeof fetch
): void {
  const tried = `${locale}|${area}`; // the language is part of the key: a switch fetches the new language's texts
  if (prefetchTried.has(tried)) return;
  const missing = missingNamespaces(locale, namespaces);
  if (missing.length === 0) return;
  if (prefetching) {
    // One request at a time, but a pointer that sweeps down a menu and rests on a link must not lose it: the latest intent
    // waits for the slot (one place, the newest wins). It is dropped if the pointer leaves the link first (cancelPendingPrefetch).
    pendingIntent = () => prefetchNamespaces(area, locale, namespaces, version, doFetch);
    return;
  }
  prefetchTried.add(tried);
  prefetching = true;
  // A failure stays recorded for the navigation that shares this request (it then loads the page from the server); a
  // prefetch nobody follows leaves it unread, and the next request for the same texts clears it.
  void ensureNamespaces(locale, missing, version, doFetch).then(() => {
    prefetching = false;
    const next = pendingIntent;
    pendingIntent = null;
    next?.();
  });
}

let pendingIntent: (() => void) | null = null;
/** The pointer left the link (or focus did): a prefetch that was only waiting for the slot is no longer wanted. */
export const cancelPendingPrefetch = () => {
  pendingIntent = null;
};

/** Test helper: forget everything. */
// pq-allow(unused-export): test seam, imported by the admin-intl-provider tests
export function resetMessageStore(): void {
  loaded.clear();
  inflight.clear();
  failed.clear();
  fullLoad = false;
  wanted = null;
  prefetching = false;
  pendingIntent = null;
  prefetchTried.clear();
}
