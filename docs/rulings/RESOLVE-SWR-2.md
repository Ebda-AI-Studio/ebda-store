# RESOLVE-SWR-2

Ruling RESOLVE-SWR-2 (2026-12-08) - the first visitor of a quiet shop does not wait for the store lookup or the
cash-on-delivery lookup: the storefront shows the answer it already has and refreshes it behind the page. An answer older
than a purge of that shop is never shown.

## Why

- A render waits for `GET /public/store/resolve` before it can start any other read, and the remembered answer was good for
  60 s only. On a quiet shop every visit paid that call first. The product page then also waited for `GET /payments/config`,
  which was never cached.
- Any order or product edit also dropped the remembered lookup, although the lookup holds no product, price or stock.
- Deploy warm step, 2026-12-08 12:24Z (time of the final answer): first page of a demo shop 3.7-6.1 s; pages of the other
  language, never rendered before but with the same data at hand, mostly 0.6-0.8 s. The wait is API reads, not the Worker
  start (40 ms) and not rendering.

## Decision

1. `store-resolve-cache.ts`: a remembered shop older than 60 s and younger than `STALE_SERVE_MS` (6 h, the same window as the
   stored page, STORE-EDGE-4) is used at once; one refresh runs in `waitUntil`. "No such shop" answers keep their 30 s.
2. Product, category, bundle and blog purges no longer drop the remembered lookup. `layout:<id>` and `pwa:<id>` write a second
   epoch, `store/<id>`; the lookup checks `all`, `host/<host>` and `store/<id>`. Stored pages still check `id/<id>`: prices,
   stock and "sold out" are purged exactly as before.
3. An answer that was read less than `PURGE_SETTLE_MS` (2 min) after a purge is not used past its 60 s: the API's own KV copy
   can lag a purge by up to 60 s in another data centre, and that lag must not be stretched to hours.
4. The edge check of a shop (language redirect of `/`, permission to store a page) reads the same remembered answer
   (`rememberedResolve`), so it does not bring the waiting call back.
5. The cash-on-delivery line is read through the data cache under `layout:<id>`, and `PaymentService.clearCache`, where every
   payment-settings write ends, purges that tag. Before, a stored product page could show the old line for up to 6 h.
6. The repairs that wrote a status or plan without a purge now purge (taken from #909): the hourly store-directory
   reconciler, the plan-tier repair and a retried downgrade. `tests/unit/store-writes-purge-lookup.test.ts` fails when a file
   writes a store's status, plan, address or deletion and clears nothing.

## Longest delay until a change shows

| Change                                            | Purge arrives                                             | Purge lost                                           |
| ------------------------------------------------- | --------------------------------------------------------- | ---------------------------------------------------- |
| suspended, plan ended, domain moved, shop deleted | 2 s (epoch memo), at most about 2 min with the KV lag (3) | first visit within 6 h, then refreshed (as the page) |
| price, stock, sold out                            | unchanged                                                 | unchanged                                            |
| cash on delivery on or off                        | 2 s                                                       | first visit, then refreshed                          |

A purge that does not arrive is retried and then raises the P1 alert (STORE-EDGE-4). Cart, checkout, order and payment never
read these answers: they ask the API, which refuses a closed shop.

## Not done

- #909 caches the lookup in the API for 10 minutes; that does not help a shop with one visitor an hour. Its
  missing purges are in this change, its API cache is not.
- A product page nobody has opened, or the first visit after an order, still waits for one API read.
- The stored page lives in one data centre and one build (WEB-COLD-3).

Size: `posthog-js` runs in the browser only, so the Cloudflare build gives the server an empty stand-in, like Sentry
(WEB-COLD-3). It was a 304 KB server chunk in a local build of d88b1fc17; the new total is read in CI.

Guard: `apps/web/src/lib/__tests__/first-visit-budget.test.ts` counts the API calls a product page waits for.

Cost if wrong: one visitor after a quiet spell sees a shop's old name, theme or opening state for one page view; no order can
be placed on it.
