# Proxied Set-Cookie is never cacheable

Register row 761 (SECURITY). The first-party storefront proxy (`apps/web/src/app/api/v1/[...path]/route.ts`, store#992) re-issues the API's session cookies. `buildDownstreamHeaders` only set `Cache-Control: private, no-store` when the API sent none, so an API `public` or `s-maxage` header would let a shared cache store and replay one shopper's session cookie to the next.

## What must work

- Any proxied response carrying Set-Cookie leaves with exactly `Cache-Control: private, no-store`.
- A cookie-less answer keeps the API's own Cache-Control; the sign-in, refresh and logout flows are unchanged.

## Sweep

Set-Cookie is forwarded from upstream in one place: `appendRewrittenCookies` (auth-proxy.ts), called only by the proxy route. The edge caches (store-edge-cache.ts, demo-edge-cache.ts) already refuse or strip Set-Cookie responses. The header is forced there.

## Done means

workerd test `apps/api/workers-do/storefront-set-cookie-no-store.test.ts` fails without the fix and passes with it; the existing first-party session test stays green.
