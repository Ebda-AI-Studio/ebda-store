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
/** A full page load of the target was started after a failed text fetch: nothing may fetch again until it lands. */
export const fullLoadStarted = () => fullLoad;
export const markFullLoad = () => {
  fullLoad = true;
};

/** Test helper: forget everything. */
// pq-allow(unused-export): test seam, imported by the admin-intl-provider tests
export function resetMessageStore(): void {
  loaded.clear();
  inflight.clear();
  failed.clear();
  fullLoad = false;
}
