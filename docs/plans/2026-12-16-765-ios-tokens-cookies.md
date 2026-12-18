# Row 765: iOS session tokens out of localStorage, into httpOnly cookies

Ruling (DECISIONS-BATCH1-1216, Ahmad): "765 iOS tokens -> FIX: move to secure httpOnly cookies (auth PR, independent review)".
Status: PLAN ONLY. No code until the controller has read this.

## 1. What reads and writes the localStorage copy today (measured on origin/main)

Writers (all three are `isIosWebkit()`-gated, all in `apps/web/src/lib/api.ts`, the shopper storefront):

- `:841` rotated `refreshToken` after `/auth/refresh`
- `:856` `accessToken` (key `accessToken`) after `/auth/refresh`, the "iOS body lane" (PR 2301 audit P1)
- `:1172` `refreshToken` after login / register / mfa

Readers: `api.ts` `readStoredRefreshToken` and `readStoredAccessToken` (sent as a Bearer, which outranks the cookie),
`hasSessionEvidence`, `OrderDetailClient.tsx` and `SettingsClient.tsx` (direct download / settings calls),
`packages/ui/src/utils/session-answer.ts`, `session-account.ts` (reads the access token's claims) and
`session-sign-out.ts` (copies the refresh token into `PENDING_LOGOUT_KEY`, a second localStorage copy).

Admin and orders: they only READ and REMOVE `accessToken` / `refreshToken`; nothing in `apps/admin/src` or `apps/orders/src`
writes them any more (grep: the only token-ish `setItem` is `csrfToken`). They are residue readers. Their cookie is
`store.ebda.app` -> `api.ebda.app`, which is the same site (same registrable domain), so ITP third-party blocking does not apply.

## 2. Why it was added

#340 (ae6d44e269) mirrored the tokens because the API cookie is `SameSite=None` on `api.ebda.app`. On a merchant custom domain
(ameliaaurum.com) that is a THIRD-PARTY cookie: Safari/ITP drops it, so iOS shoppers were logged out ("unreliable for installed PWAs").
STORE-QA-119 later made the storefront browser talk only to its own origin (`/api/v1/*`, `app/api/v1/[...path]/route.ts`, rules in
`lib/auth-proxy.ts`). The relay re-issues the two session cookies HOST-ONLY (no Domain) and `SameSite=Lax`, so they are first-party on
every host (custom domain, `<slug>.ebda.app`). The original reason for the localStorage copy no longer applies to the storefront.
The copy stayed as a leftover that is an XSS-readable 365-day credential.

## 3. Cookie design (what the relay already does stays; nothing weaker is introduced)

- `token` (access) and `refresh_token`: `HttpOnly`, `Secure` on https, host-only (NO `Domain`, so a `slug.ebda.app` cookie never reaches
  another shop or `myebda.com`, and no custom domain shares anything), `Path=/`, `SameSite=Lax` (Strict would drop the session on every
  inbound link from WhatsApp / ads), maxAge unchanged (365 d refresh window).
- Across hosts: nothing is shared by design; each host has its own session. Custom domain sign-in goes through that host's relay.
- CSRF: unchanged double-submit. `csrfToken` stays in localStorage on purpose (it is not a credential; the header proves our own page),
  plus `SameSite=Lax`, plus the relay keeps the browser's own `Origin`. The `/auth/refresh` mint gate `mayIssueCsrfToken` is untouched.
- Refresh flow: unchanged cookie lane. Browser POSTs `/auth/refresh` with an empty body through the relay, the server rotates both
  cookies, answers `{ refreshed: true, csrfToken }`. The `hadSession` marker (not a credential) and the one evidence-free probe per tab
  (#2164) stay. The Bearer path (`buildHeaders` reading `accessToken`) is deleted from the storefront.
- Logout: the storefront sends no token once migrated; the server revokes the session of the cookie it receives. (`PENDING_LOGOUT_KEY` is admin/orders only and its token argument is dead residue there; left alone.)

## 3b. As built (controller conditions 1 to 3)

- Page host: the relay (`/api/v1`) lives on the page's own origin, so its Set-Cookie always comes from the page host. It also names that host (`x-ebda-relay-host`) and the
  fetch wrapper signs it with its own HKDF key (`x-ebda-relay-sig`: method, path, query, host, address, time; 60 s). The browser cannot send these (blocked in `auth-proxy.ts`).
- API: `cf/ssr-client-ip.ts` strips every inbound copy, verifies with WebCrypto `verify` (constant time), and only then sets an internal marker that `app.ts` turns into
  `relayVerifiedHosts`. Only POST /auth/refresh reads it (test pins one read, inside that route); login/register/mfa never do.
- `lib/relay-migration.ts`: cookies are installed only when the verified host equals the browser `Origin` (https in production). The answer is `{ refreshed, migrated, csrfToken }`, no token pair.
- One use per token = the existing rotation (integration test: a replay outside the grace window revokes the family); a replay inside the short race grace gets a new pair, as before.
- Telemetry: `legacy_body_token_refresh` log with `outcome` `migrated` or `body_only`, no token and no user id. Remove the lane when both are zero for 30 days.

## 4. Migration for already signed-in iOS users (no logout storm)

Problem: an iOS user today has the token only in localStorage; the cookie may already be gone. Just deleting the key would sign them out.

1. On first load after the deploy, if `refreshToken` is in localStorage (iOS), the client sends ONE body-lane `/auth/refresh` through the relay.
2. Server change (the only API change, auth code, needs the independent review): today a body token only gets `Set-Cookie` when it equals the
   caller's own cookie or the Origin is a platform origin (issue 2217: stops a merchant-controlled page planting an attacker's session).
   Add one narrow case: the request came through OUR relay (signed `x-ebda-proxy-hop`) AND the browser `Origin` equals the host the relay
   served. A cross-site page keeps its own foreign Origin, so it still gets no cookie. I will confirm the exact signed fields in
   `ssr-client-ip.ts` / `auth-proxy.ts` before coding, and stop and ask if the hop cannot prove the origin.
3. The client removes `refreshToken` and `accessToken` ONLY after a 2xx with `refreshed: true` (cookie installed). 401/400 = session truly dead:
   clear as today. Network error or 429: keep the key and retry next load. Nobody is logged out by the migration itself.
4. The migration reader is removed in a follow-up after the longest legacy window we care about (30 days), tracked as its own register row.

## 5. Tests

- Fails if tokens touch localStorage: (a) AST test over `apps/web/src` and `packages/ui/src`: no `setItem` of `refreshToken` / `accessToken` /
  `token` except inside the one migration module (allow-list of one file); (b) runtime test with an iOS user agent and a login / register /
  refresh response carrying tokens: `localStorage` ends with no `refreshToken` and no `accessToken` key. Recorded mutation: put the write back, both go red.
- Migration: legacy token -> exactly one body refresh -> keys removed on `refreshed:true`; kept on network error and on 429; cleared on 401; no logout call.
- API (workerd): body token + relay hop + same Origin -> `Set-Cookie` for both cookies; body token + foreign Origin -> NO `Set-Cookie` (2217 pin stays);
  ambient-cookie refresh still returns no token in the body.
- Relay: the rewritten cookies are `HttpOnly`, `Lax`, host-only (pin in the existing auth-proxy tests).
- Existing pins updated, not deleted: `tests/unit/web-refresh-token-ios-gate.test.ts`, `LoginClient.session.test.tsx`, `storefront-first-party-api.test.ts`.

## 6. What I cannot prove from here, and the risk

- A real iPhone / installed PWA is needed to see ITP behaviour. Playwright WebKit can show the cookie flags and the flow, not ITP eviction.
  The verifier must run an iOS Safari pass on a custom domain AND a `<slug>.ebda.app` host (host matrix rule).
- Safari caps some cookies to 7 days when the responding server looks third-party (CNAME / IP cloaking rules). The relay answers from the page's own
  host, which should be exempt, but it is unverified for merchant custom domains. If it is capped, iOS custom-domain shoppers re-login weekly.
  That is worse than today for them only if the cookie was already being dropped, and it is the price of removing the XSS-readable token; I will report it, not hide it.
- No secrets and no production writes are involved. Auth change, so it holds for the independent review and Ahmad's stamp.

## 7. Out of scope

Admin and orders residue readers (`localStorage.removeItem` of the dead keys is harmless and stays one more release). Row 765's "force-language"
cross-reference (a cookie-name row) is a different item.
