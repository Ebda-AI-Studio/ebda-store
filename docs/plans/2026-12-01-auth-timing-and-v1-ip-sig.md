# Auth: forgot-password timing and the retired v1 client-IP signature (register rows 765, 766)

Status lives in the register; open until both rows are LIVE-VERIFIED. AUTH path: Opus review + stamp.

## Four lines

- Must work: forgot-password answers a found and an unknown address alike with no awaited-write difference; a storefront-forwarded address is believed only on the exact request it was signed for.
- Flows exercised: POST /auth/forgot-password (found / unknown / failing audit); resolveClientAddress with v1, v2, proxy-hop on sign-in, forgot-password and a public read; the storefront's `/api/v1` proxy chain (existing test).
- Must NOT change: the response body and status of forgot-password; the audit row still written for a found account; the v2 trusted-render rules and limiter keys; the storefront sender.
- Done: the tests below, each red when its fix is reverted (PR "Mutation check").

## 765 (timing)

The `auth.password_reset.requested` audit insert was `await`ed only when an account was found. It now runs through `cfWaitUntil` (after the response, failure logged). Not changed: the DO customer-auth path does its token issue inside `requestReset` before answering (a larger found-vs-unknown difference than one insert); noted for the register, not in this PR.

## 766 (v1 signature)

v1 (`x-ebda-ssr-auth`, HMAC over the address only) cannot be bound to a route. Callers: only the storefront fetch wrapper (`apps/web/ssr-client-address.ts`), which sends v2 on every API fetch next to it. So v1 is retired on the API: still stripped, never believed; `verifyClientIpSignature` removed. v2 already binds method + path + query + store host + address + time. The web sender still emits the v1 header (harmless; dropping it is a later web change).

## Tests

`tests/unit/forgot-password-timing.test.ts` (audit write never completes, answer still arrives; found = unknown), `tests/unit/ssr-client-ip.test.ts` (v1 refused, v1 + proxy-hop refused on every route), `apps/api/workers-do/ssr-forward-signature.test.ts` (workerd WebCrypto: v1 replay with proxy-hop refused on other routes; a v2 for one route refused on another; control accepted).
