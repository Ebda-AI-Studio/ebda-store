# Storefront caching and hit-path CPU (COST-LIMITS-1216, PR-3)

Source: the cost-limits audit of 2026-12-16 (sections 1A and 3 PR-3), decided by Ahmad as COST-LIMITS-1216. Scope: `apps/web` only.

## Problem

The storefront HTML edge cache (`apps/web/store-edge-cache.ts`) already exists and is on for every store. The measured cost is about 140 ms of Worker CPU per request, which is most likely hit-path overhead plus avoidable misses and bypasses (unmeasured; see Not verified). Ranked candidates:

1. `renewNonce` decodes the whole page, runs `split/join` and re-encodes it on every HIT and STALE.
2. A visitor with a consent cookie or a PostHog cookie bypasses the cache and gets a full render every time. After the first click on the banner that is most real traffic.
3. Every entry older than 60 s is refreshed by a full render in the background.
4. Click-tracking parameters bypass the cache outside a `/ar|/en` path.

## Changes

1. **Nonce swap on bytes** (`csp-nonce-renew.ts`). The nonce is ASCII and the fresh one has the same length, so each chunk is copied once and patched in the copy. No decode, no `split/join`, no re-encode. A match cut by a chunk edge is completed from a held-back tail. The CSP stays nonce-based; nothing about `strict-dynamic` changes. A chunk is never written to (it may be shared with the stored copy through `tee`).
2. **Key function** (`storeEdgeDecision`, `edgeCookieClass`).
   - Cookies allowed: the language cookie, the consent cookie, PostHog's `ph_*_posthog`. Any other cookie, a malformed or duplicated consent cookie, or a header over 1200 bytes bypasses.
   - The consent cookie's value decides whether pixel scripts are rendered into the page (`layout.tsx`), so it is part of the key: none, refused (`0`), accepted (`1`). A visitor with no cookie keeps the key it always had. The timestamp inside the cookie is not part of the key.
   - The page is rendered from a canonical cookie header (language plus a canonical consent), never from the visitor's own, so a stored copy holds nothing of the visitor that caused the render.
   - `utm_*`, `fbclid`, `gclid` and the other click-tracking parameters are ignored on every path. The render request drops them. A redirect answer is asked again with the original query, so the visitor keeps their parameters.
   - The cache never stores a `Set-Cookie`. The per-visitor language cookie re-issue on `/ar|/en` pages is unchanged.
   - Bearer and private pages (review of #1510): the guest order page `/o/<token>` was cached (it was not in the bypass list, and a status change purges nothing). `o` and the other order, track, invoice, payment, return and credential roots now bypass, with or without a language prefix. As a general rule the store layer never stores a response whose own Cache-Control has `private` or `no-store`. Next's default `private, no-cache, no-store, max-age=0, must-revalidate` is excluded from that rule on purpose: every storefront page leaves the origin with it (measured on a production build), so it says nothing about the page. The demo layer is untouched: it caches look previews, which carry `private, no-store` on purpose.
3. **Fresh TTL 60 s to 300 s.** A copy is refreshed only when it is past fresh, and an entry whose epoch moved is not served at all. Purge-on-write is unchanged (`storefront-edge-write-paths.test.ts` stays green; its constant assertion moves to 300). The remembered store lookup keeps its own 60 s window (`LOOKUP_FRESH_S`): a suspended or re-hosted store must stop resolving within a minute whatever the page TTL is.
4. **Counters** (`edge-stats.ts`). `HIT / STALE / MISS / COALESCED / UNSTORED / BYPASS` plus the bypass reason (`cookie / query / path / header / host`) go to the Analytics Engine dataset `ebda_web_edge_cache` (binding `EDGE_STATS`, added in `scripts/cf-setup-local.sh` because `wrangler.jsonc` is generated), sampled 1 in 10, each point weighted 10. No host, path or visitor data. Unbound means no counting.

## Tests

- `tests/unit/store-edge-cpu-1216.test.ts`: the key-function table (consent cookie cacheable, session cookie bypasses, utm gives the same key, any other query bypasses; store subdomain and custom domain); consent variants never share a page; the canonical render cookie; fresh 300 s; a stale or fresh entry whose epoch moved is not served; the counters; `renewNonce` on a ~200 KB fixture (correct for every chunk size, copied and scanned under 1.05x the body, no `TextDecoder`, input chunks untouched).
- `tests/unit/store-edge-cache.test.ts`: the unprefixed-utm case and the redirect case.

## Not verified

- No live CPU profile, hit ratio or Workers metrics were read. The target (p50 CPU on a HIT from about 140 ms to under 40 ms) needs the new counters and the Workers metrics after deploy.
- Live check after deploy, on both host classes (a `<slug>.ebda.app` store and a custom domain): HIT after a consent click, a session cookie still bypasses, a `?utm_source=` URL is a HIT, the response carries a fresh nonce that matches its CSP, a price change purges.
- The `EDGE_STATS` dataset is created on first write; the dashboard query is not written yet.
