Ruling WEB-TTFB-TIMING-1 (2026-12-14, register row 252): a storefront HTML response carries a `Server-Timing` header with the phases the request waited for, so a cold hit names its own slow wait.

Why: a cold first request measured 2.6 to 2.9 s (budget 2.5 s) and nothing said which wait it was. The Worker startup is 38 ms of CPU (worker-startup-budget-web.json), the API already tallies its own storage calls (`io-tally.ts`), the storefront showed only `earlyhints`.

What (`apps/web/request-timing.ts`, wired in `sentry-worker-entry.ts` and the API fetch wrapper in `ssr-client-address.ts`): `resolve` (API store lookups), `auth` (API calls under /auth/), `data` (every other API call), `api-<kind>` (the API's own d1 / store-do / auth-state / do-other / accounts / kv / handler tally, read from the `Server-Timing` the API already returns), `r2` (the Worker's own R2 operations), `origin` (the Next render up to the response head), `edge` (what the edge HTML cache did), `total` (request start to response head). Each entry is `name;desc="<calls>";dur=<ms>`; parallel calls add up, so `data` can exceed `origin`.

Safe by construction: no new calls (it times awaits the request already makes, with `performance.now()`); names and durations only (an API call is filed under a fixed word, never its path; the edge state is cut to letters and dashes); HTML responses only; the header is set on the way out, after the edge cache stored its copy, so a cached page never replays an old number; the body is not buffered. What it cannot show: the streaming of the body after the head, and OpenNext's own R2 data-cache reads (they sit inside `origin`).

Use: `curl -s -o /dev/null -D - https://<store host>/ar?cb=$RANDOM | grep -i server-timing`, first request after a quiet spell.

Cost if wrong: a few hundred bytes on each HTML response, and a wrong number in a diagnostic header. No behaviour changes.
