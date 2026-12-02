# Storefront stops sending the retired v1 client-IP signature

Register row 768 (cleanup). The API strips and ignores `x-ebda-ssr-auth` since store#1260 (v1 covered the address only and could be replayed). The storefront fetch wrapper still sent it next to the v2 signature, and carried a v1 signer only it used.

## What must work

- The web fetch wrapper sends `x-ebda-client-ip` + `x-ebda-ssr-v2` to the API origin and never `x-ebda-ssr-auth`.
- v2 signing, the no-shopper `none` marker and the API behaviour are untouched.

## Change

Removed from `apps/web/ssr-client-address.ts`: the header constant, the v1 signing context, `signClientIp`, the per-request v1 signature. The API tests that model a captured v1 signature use a test-only fixture `tests/helpers/legacy-v1-signature.ts`.

## Done means

`ssr-client-ip.test.ts` asserts v2 present and v1 absent on every forwarded API fetch; re-adding the v1 header turns it red.
