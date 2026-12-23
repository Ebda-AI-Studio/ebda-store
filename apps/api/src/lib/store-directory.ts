/**
 * Cached store-directory READS (NEON-SCALE-1 rule 1, Rulings NZ-D1, NEON-ZERO-3).
 *
 * `lookupStoreCached` answers slug / verified custom domain / id -> `{ id, status }` from the shared public cache
 * (`getCached`: KV_CACHE behind the strongly consistent generation counters), filling from D1 only on a miss. An UNKNOWN
 * key is NEVER cached (DO-CALLS-ALL-1221): a probe costs one indexed D1 read, no KV write and no Durable Object call, and a store created a moment later resolves at once.
 *
 * The cached entry is status-AGNOSTIC (every live status, soft-deleted excluded); the caller's `statuses` filter is applied
 * on the way out, so one entry serves the public (active, suspended) and preview (+ inactive) views.
 *
 * STALENESS CLASS (Ruling NZ-D1): `status`, slug and domain are NEVER-stale in intent. Event invalidation: `bustStoreCaches`
 * (services/store.service.ts, called on every write of slug / domain / status / plan / billing suspension / creation) calls
 * `invalidateStoreDirectory`. KV delete reaches other data centres within ~60 s, so on storefront READS a just-suspended
 * store may still resolve for <= 60 s. RESIDUAL, accepted: reads only. WRITE paths (cart, checkout, order, payment, account,
 * every admin route) MUST NOT use this module: they call `lookupStore` (D1 primary) or the StoreDO and refuse a suspended
 * store. A retired slug / domain (the OLD value of a change) is not known to the invalidator and expires on its TTL (60 s).
 * Cost if wrong: a suspended store's pages stay browsable for up to a minute; no sale can complete.
 */
import { getCached, invalidateCached } from './public-cache';
import { allInvalidations } from './all-invalidations';
import { lookupStore, type StoreStatusName } from './definer';
import { isLegacyReservedSlug, storeHost } from '@ebda/shared';

/** One minute: the KV floor, and the NZ-D1 residual. Positive and negative entries share it. */
export const DIRECTORY_TTL_SECONDS = 60;

type Match = { id?: string | null; slug?: string | null; domain?: string | null };
type Entry = { id: string; status: StoreStatusName; isDemo?: boolean } | { none: true };

const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,62})$/;
const HOST_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ALL_LIVE: readonly StoreStatusName[] = ['active', 'inactive', 'suspended'];

/** Cache key of one directory entry. The value (an id, a slug or a verified domain) resolves to EXACTLY ONE store, so the key is tenant-scoped by construction. */
export function directoryCacheKey(kind: 'id' | 'slug' | 'domain', value: string): string {
  return `dir:${kind}:${value}`;
}
const keyOf = {
  id: (id: string) => directoryCacheKey('id', id),
  slug: (slug: string) => directoryCacheKey('slug', slug),
  domain: (domain: string) => directoryCacheKey('domain', domain),
};

/**
 * Single-key lookup (id OR slug OR domain), cached. Anything malformed, reserved, or carrying more than one key resolves
 * without touching cache or D1 (multi-key precedence stays in `lookupStore`).
 */
export async function lookupStoreCached(
  match: Match,
  statuses: readonly StoreStatusName[] = ['active']
): Promise<{ id: string; status: string; isDemo?: boolean } | null> {
  const keys = [match.id, match.slug, match.domain].filter(Boolean);
  if (keys.length === 0) return null;
  if (keys.length !== 1) return lookupStore(match, statuses);

  let kind: 'id' | 'slug' | 'domain';
  let value: string;
  let fill: Match;
  if (match.id) {
    if (!UUID_RE.test(match.id)) return null;
    kind = 'id';
    value = match.id;
    fill = { id: match.id };
  } else if (match.slug) {
    const slug = match.slug.toLowerCase();
    if (!SLUG_RE.test(slug) || isLegacyReservedSlug(slug)) return null;
    kind = 'slug';
    value = slug;
    fill = { slug };
  } else {
    const domain = match.domain!.toLowerCase();
    if (!HOST_RE.test(domain)) return null;
    kind = 'domain';
    value = domain;
    fill = { domain };
  }

  const key = directoryCacheKey(kind, value);
  const asEntry = (hit: { id: string; status: string; isDemo?: boolean }): Entry => ({
    id: hit.id,
    status: hit.status as StoreStatusName,
    ...(typeof hit.isDemo === 'boolean' ? { isDemo: hit.isDemo } : {}),
  });
  // An UNKNOWN key is NEVER cached anywhere (DO-CALLS-ALL-1221): bot hostnames are unbounded, a cache write per attacker-chosen key costs
  // more than the reads it saves, and a store created a moment later must resolve at once. On a miss `beforeFill` asks D1 directly; a
  // negative costs one indexed D1 read, no generation read (a Durable Object round trip) and no write. Only a real store runs the guarded
  // fill (which needs its own D1 read AFTER the generation read, so a race with a write cannot cache the old row).
  const entry = await getCached<Entry | null>(
    key,
    DIRECTORY_TTL_SECONDS,
    async () => {
      const hit = await lookupStore(fill, ALL_LIVE);
      return hit ? asEntry(hit) : null;
    },
    {
      cacheIf: e => e !== null,
      beforeFill: async () => ((await lookupStore(fill, ALL_LIVE)) ? undefined : { value: null }),
    }
  );
  // an older `{ none: true }` entry (written before negatives stopped being cached) expires within the 60 s TTL: it answers "not found"
  if (!entry || 'none' in entry) return null;
  return statuses.includes(entry.status) ? entry : null;
}

/** Drop every directory entry a store write can have changed. Called from `bustStoreCaches`. */
export async function invalidateStoreDirectory(
  storeId: string,
  slug: string | null,
  domain?: string | null,
  previous: { slug?: string | null; domain?: string | null } = {}
): Promise<void> {
  // The OLD slug / domain must stop resolving to this store, and a domain that MOVED from another store must resolve to its
  // new owner: entries are keyed by VALUE, so clearing the old and the new value covers both.
  const slugs = new Set(
    [slug, previous.slug].filter((s): s is string => !!s).map(s => s.toLowerCase())
  );
  const domains = new Set(
    [domain, previous.domain].filter((d): d is string => !!d).map(d => d.toLowerCase())
  );
  await allInvalidations(
    [
      keyOf.id(storeId),
      ...[...slugs].flatMap(s => [keyOf.slug(s), keyOf.domain(storeHost(s))]),
      ...[...domains].map(d => keyOf.domain(d)),
    ].map(key => invalidateCached(key))
  );
}
