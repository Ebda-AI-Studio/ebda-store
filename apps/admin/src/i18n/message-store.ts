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
  const p = doFetch(url, { credentials: 'same-origin' })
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
let fullLoadTimer: ReturnType<typeof setTimeout> | undefined;
let pageshowArmed = false;
/**
 * How long the flag below lives. A page load that the merchant cancels ("Stay" on the unsaved-changes prompt) never leaves the
 * page, so the flag must not outlive the attempt: links would suspend for ever on a promise nobody resolves.
 */
// pq-allow(unused-export): test seam, imported by the message-store and provider tests
export const FULL_LOAD_RESET_MS = 3_000;
/** What a link clicked while the flag is set waits on: ONE promise, resolved when the flag clears, so React renders it again. */
let flagCleared: { promise: Promise<void>; resolve: () => void } | null = null;
const clearFullLoad = () => {
  fullLoad = false;
  if (fullLoadTimer !== undefined) clearTimeout(fullLoadTimer);
  fullLoadTimer = undefined;
  flagCleared?.resolve();
  flagCleared = null;
};
/** A full page load of the target was started after a failed text fetch: nothing may fetch again until it lands. */
export const fullLoadStarted = () => fullLoad;
/** The promise to suspend on while {@link fullLoadStarted}: it settles when the flag clears (reset, or the page shown again). */
export const fullLoadCleared = (): Promise<void> => {
  if (!flagCleared) {
    let resolve!: () => void;
    const promise = new Promise<void>(r => (resolve = r));
    flagCleared = { promise, resolve };
  }
  return flagCleared.promise;
};
export const markFullLoad = () => {
  fullLoad = true;
  if (fullLoadTimer !== undefined) clearTimeout(fullLoadTimer);
  fullLoadTimer = setTimeout(clearFullLoad, FULL_LOAD_RESET_MS);
  // the page shown again from the back/forward cache is the same page with a stale flag and a spent slot: the earlier load is over
  if (!pageshowArmed && typeof window !== 'undefined') {
    pageshowArmed = true;
    window.addEventListener('pageshow', () => {
      clearFullLoad();
      loadStarted.clear();
      refused.clear();
    });
  }
};

const loadStarted = new Set<string>();
const refused = new Set<string>();
/**
 * At most ONE automatic full page load per failed address. The 3 s reset above cannot tell "the merchant chose Stay" from "the
 * document is still loading", so a slow load must never be restarted by a second failure of the same address. Take the slot
 * FIRST and call {@link markFullLoad} only when a load really starts: a refused attempt must not block the other links.
 */
export const takeFullLoadSlot = (target: string): boolean => {
  if (loadStarted.has(target)) {
    refused.add(target); // this address stays pending (no more requests for it); every other link works
    return false;
  }
  loadStarted.add(target);
  return true;
};
/** The one load of this address was already used and it failed again: do not ask again (until the page is shown again). */
export const addressRefused = (target: string): boolean => refused.has(target);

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
  if (prefetching || prefetchTried.has(tried)) return;
  const missing = missingNamespaces(locale, namespaces);
  if (missing.length === 0) return;
  prefetchTried.add(tried);
  prefetching = true;
  // A failure stays recorded for the navigation that shares this request (it then loads the page from the server); a
  // prefetch nobody follows leaves it unread, and the next request for the same texts clears it.
  void ensureNamespaces(locale, missing, version, doFetch).then(() => {
    prefetching = false;
  });
}

/** Test helper: forget everything. */
// pq-allow(unused-export): test seam, imported by the admin-intl-provider tests
export function resetMessageStore(): void {
  loaded.clear();
  inflight.clear();
  failed.clear();
  clearFullLoad();
  wanted = null;
  prefetching = false;
  prefetchTried.clear();
  loadStarted.clear();
  refused.clear();
}
