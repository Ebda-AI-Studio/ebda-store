import type { Response } from 'express';
import { EDGE_CLASS_HEADER, EDGE_FILL_HEADER, edgeSnapshotOf } from './edge-gens';

/** The editor canvas token header (utils/store-helpers.ts OWNER_PREVIEW_TOKEN_HEADER; kept dependency-free here). */
const OWNER_PREVIEW_HEADER = 'x-builder-preview-token';

/**
 * Apply CDN-friendly Cache-Control + Vary headers so whatever edge/CDN sits
 * in front of the API (`api.ebda.app`, Railway-hosted) can cache public
 * read responses. Storefront reads are tenant-scoped via `x-store-id` OR
 * `x-store-domain` (`getStoreIdFromRequest` falls back to the domain header,
 * and the storefront's feed proxy sends ONLY `x-store-domain` for
 * custom-domain merchants) — so BOTH headers are default Vary tokens: a
 * Vary of `x-store-id` alone would key domain-selected responses on an
 * always-absent header and serve one merchant's payload to every other
 * custom-domain merchant (audit-followup #1145/#1160). Callers add
 * `Accept-Language` via `varyOn` for the few per-locale payloads.
 *
 * sMaxAge: how long the edge serves the cached copy without revalidating.
 * staleWhileRevalidate: how long after sMaxAge expires the edge will
 * still return the stale copy while it kicks off a background refresh.
 *
 * The merchant-perceived staleness window for any admin-driven change is
 * roughly `sMaxAge` because the API also calls `invalidateCached(...)`
 * on writes (Redis L1 layer); the edge L2 just respects the TTL — IF
 * something in front of the API actually honors `Cache-Control`. VERIFIED
 * 2026-09-02: `api.ebda.app` IS Cloudflare-proxied (live response carries
 * `server: cloudflare` + `cf-ray`), but `cf-cache-status: DYNAMIC` — CF does
 * not cache these JSON responses without an explicit cache rule, so today
 * these headers are honored-but-inert.
 *
 * UPDATE (SEO-3, Ruling EDGE-API-1): the API Worker now honours them itself. `cf/public-edge-cache.ts` stores the
 * anonymous catalogue reads that call this helper in the Workers Cache API (keyed on store host, CORS origin, path
 * and sorted query, so Vary is not needed for correctness there) and serves a copy only while the cache generations
 * it was filled under (`lib/edge-gens.ts`) are unchanged. A price/stock write therefore invalidates it in every
 * data centre; `neverStale` marks those routes so the stale-while-revalidate tail is never served for them.
 *
 * The Vary set below is NOT load-bearing on Cloudflare even once a cache
 * rule IS added: Cloudflare's cache key ignores the `Vary` header (other
 * than `Vary: Accept-Encoding`) unless the account has the Enterprise-only
 * "Cache by Vary header" / "Vary for images" feature turned on for that
 * rule — plain `Vary` tokens like the ones this file sets are otherwise
 * invisible to CF's cache-key computation (audit-followup #1269). If edge
 * caching of these tenant-scoped responses is ever turned on, key the cache
 * explicitly on store id — a CF Cache Rule custom cache key, or a
 * URL-embedded tenant segment — rather than relying on Vary. `Vary` still
 * matters for any Vary-respecting cache in front of Cloudflare (browsers,
 * corporate proxies), which is why it stays set.
 * (Supersedes the 2026-07-13 open item in
 * docs/audits/2026-07-13-cache-stampede.md.)
 *
 * Don't apply to authenticated reads — most CDNs won't cache responses
 * with `Cache-Control: private` or with cookies. Public reads only.
 *
 * (Formerly said "Vercel's edge" — Vercel was cancelled 2026-07-07; the
 * SWR contract itself is unchanged, only the doc comment was stale.)
 */
export function setEdgeCache(
  res: Response,
  opts: {
    /** Edge fresh-cache window in seconds. */
    sMaxAge: number;
    /** Stale-while-revalidate window in seconds. */
    staleWhileRevalidate?: number;
    /** Vary tokens beyond the defaults (`x-store-id`, `x-store-domain`).
     *  Add `'Accept-Language'` for locale-split payloads. */
    varyOn?: string[];
    /**
     * NEVER-stale payload (price, stock, availability): the Worker edge layer serves it only inside the fresh
     * window and only while its cache generations are unchanged, never from the stale-while-revalidate tail.
     */
    neverStale?: boolean;
  }
): void {
  // Design review I3 (B2B): a response that was computed for a SIGNED-IN caller may differ per buyer (group prices,
  // wholesale-only products) and must never be stored by a shared cache. Fixed here, in the one helper every public route
  // calls, so all 8 call sites are covered and a future caller cannot forget. The anonymous path below is unchanged.
  if (requestIsAuthenticated(res)) {
    setBuyerPrivate(res);
    return;
  }
  // CLOSED-SHOP-OWNER-PREVIEW-1: a read made with the editor canvas token may be a CLOSED shop's catalogue, shown to
  // its owner only. It is never stored by a shared cache (the Worker edge layer already bypasses this header; this
  // covers every other cache), and nothing for the edge layer is attached.
  if (res.req?.headers?.[OWNER_PREVIEW_HEADER]) {
    res.setHeader('Cache-Control', 'private, no-store');
    res.vary(OWNER_PREVIEW_HEADER);
    return;
  }
  const swr = opts.staleWhileRevalidate ?? opts.sMaxAge * 5;
  res.setHeader('Cache-Control', `public, s-maxage=${opts.sMaxAge}, stale-while-revalidate=${swr}`);
  // res.vary() APPENDS (merge + case-insensitive dedupe) instead of
  // replacing — `setHeader('Vary', ...)` here used to clobber the
  // `Vary: Origin` the global cors() middleware sets (its `origin` option
  // is a function, so ACAO differs per requester), which would let a
  // caching edge replay one merchant's ACAO to every other merchant's
  // browser (audit-followup #1161).
  res.vary('x-store-id');
  res.vary('x-store-domain');
  for (const token of opts.varyOn ?? []) {
    res.vary(token);
  }
  // SEO-3: hand the Worker's edge layer (cf/public-edge-cache.ts) what it needs to store this response and
  // to know when it stops being valid. Both headers are internal and stripped before the client sees them;
  // they exist only when the layer asked for a fill.
  const snap = edgeSnapshotOf(res.req);
  if (snap) {
    res.setHeader(EDGE_FILL_HEADER, JSON.stringify(snap));
    res.setHeader(EDGE_CLASS_HEADER, opts.neverStale ? 'never' : 'bounded');
  }
}

/** True when the request carries credentials (Authorization header or the session `token` cookie). */
function requestIsAuthenticated(res: Response): boolean {
  const req = res.req as (Response['req'] & { cookies?: Record<string, string> }) | undefined;
  if (!req) return false;
  return Boolean(req.headers?.authorization) || Boolean(req.cookies?.token);
}

/**
 * Mark a response that depends on WHO is asking (buyer-specific prices, the signed-in buyer's catalogue) as private:
 * no shared cache, no CDN, no Next data cache may store it, and any cache that honours Vary keys on the credentials.
 */
export function setBuyerPrivate(res: Response): void {
  res.setHeader('Cache-Control', 'private, no-store');
  res.vary('Cookie');
  res.vary('Authorization');
}
