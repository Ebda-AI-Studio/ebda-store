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

1. `store-resolve-cache.ts`: a remembered shop older than 60 s and younger than 6 h (`STORE_EDGE_STALE_S`) is used at
   once; one refresh runs in `waitUntil`. "No such shop" answers keep their 30 s. A stored page ends 6 h after the LOOKUP it
   may be built from was read, not 6 h after its own render: from a new lookup it lives 6 h (STORE-EDGE-4), from a 5 h old one
   1 h. One window for both, so they do not add up to 12 h when a purge is lost. Cost: one R2 read before a page is rendered
   for storing. A separate, shorter limit for the lookup (2 h, worst case 8 h) was rejected.
2. Product, category, bundle and blog purges no longer drop the remembered lookup. `layout:<id>` and `pwa:<id>` write a second
   epoch, `store/<id>`; the lookup checks `all`, `host/<host>` and `store/<id>`. Stored pages still check `id/<id>`: prices,
   stock and "sold out" are purged exactly as before.
3. An answer that was read less than `PURGE_SETTLE_MS` (5 min) after a purge is not used past its 60 s. In another data centre
   the API can still answer from two copies in a row, the store directory (60 s) and the lookup answer (120 s), about 3 min
   together; that lag must not be stretched to hours.
4. The edge check of a shop (language redirect of `/`, permission to store a page) reads the same remembered answer
   (`rememberedResolve`), so it does not bring the waiting call back.
5. The cash-on-delivery line is read through the data cache under `layout:<id>`, and `PaymentService.clearCache`, where every
   payment-settings write ends, purges that tag. Before, a stored product page could show the old line for up to 6 h.
6. The repairs that wrote a status or plan without a purge now purge (taken from #909): the hourly store-directory
   reconciler, the plan-tier repair, a retried downgrade and a renewal resumed after a crash. So do a child shop's plan that
   follows its parent and a plan paid by manual transfer (also when a replay writes it): they purged products only, which no
   longer drops the lookup (2). `tests/unit/store-writes-purge-lookup.test.ts` checks every single write of a store's status,
   plan, address or deletion: a clear must follow it on its own path. A plan write of the billing service must be followed by
   its clearing effect on every path.

## Longest delay until a change shows

| Change                                                               | Purge arrives                        | Purge lost                                             | Purge lost, before this change |
| -------------------------------------------------------------------- | ------------------------------------ | ------------------------------------------------------ | ------------------------------ |
| suspended, closed, reopened, plan changed, address moved, theme      | 2 s, about 3 min with the API lag \* | 6 h after the last read of the old state \*\*          | 6 h \*\*                       |
| child shop plan, plan paid by manual transfer                        | the same (new purge)                 | the same                                               | the same                       |
| cash on delivery on or off                                           | 2 s (new purge)                      | first visit after the change, its stored page 6 h more | stored page 6 h, never purged  |
| price, stock, sold out                                               | unchanged                            | unchanged                                              | unchanged                      |
| shop FAQ, how-to, page switched off, opt-in boxes (no purge on main) | no purge yet                         | 6 h after the last read of the old state \*\*          | 6 h \*\*                       |

\* A page that is rendered and stored inside those 3 minutes can keep the old state for up to 6 h, as before (STORE-EDGE-1,
residual 4). \*\* Plus the API's own 3 minutes. Two older limits stay: while the API is down an unpurged copy up to 24 h old may
be shown (RESOLVE-BULLETPROOF-1), and a page rendered from it in the first 10 minutes of the outage can be stored
(`VERDICT_STALE_MAX_MS`) and counts 6 h from its render; and pages of our demo shops are stored for 24 h (DEMO-EDGE-1), from a
lookup that can now be up to 6 h old.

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

Cost if wrong: after a lost purge, visitors see a shop's old name, theme or opening state for up to 6 h, as before; no order
can be placed on a closed shop.
