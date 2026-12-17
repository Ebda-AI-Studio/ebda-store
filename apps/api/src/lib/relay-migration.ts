/**
 * Row 765: may a refresh token presented in the BODY install session cookies?
 *
 * Until now only when it was this browser's own cookie or the Origin was a platform origin (issue 2217: a merchant-controlled page
 * must never plant an attacker's session in a victim's browser). The storefront's iOS users still hold a legacy token in localStorage;
 * moving them to cookies needs one more case, and only this one:
 *   - the request came through OUR relay (`/api/v1`, apps/web) and its host-bound HMAC verified (cf/ssr-client-ip.ts, `relayVerifiedHosts`), AND
 *   - the browser's own `Origin` is exactly that relay host (https in production).
 * A cross-site page keeps its own foreign Origin through the relay, so it never matches. Replay is bounded twice: the signature is good
 * for +-60 s and one request, and the refresh token itself is single-use (rotation revokes it; reuse revokes the family).
 * Only POST /auth/refresh calls this. Login, register and mfa never do.
 */
type LegacyRefreshOutcome = 'migrated' | 'already_cookie' | 'body_only';

/**
 * The outcome of a refresh that presented its token in the BODY (the legacy iOS cohort). `viaRelay` = the relay lane applies: cookies are set and the
 * answer carries `migrated: true` and no token pair, so the client drops its localStorage copy. A token EQUAL to the browser's own refresh cookie is
 * the same cohort (the cookie already holds it) and answers `already_cookie` through the relay; without a verified relay it stays `body_only`.
 */
export function legacyRefreshOutcome(input: {
  presentedInBody: string | undefined;
  cookieRefreshToken: string | undefined;
  relayOk: boolean;
}): { viaRelay: boolean; outcome: LegacyRefreshOutcome | null } {
  const { presentedInBody, cookieRefreshToken, relayOk } = input;
  if (!presentedInBody) return { viaRelay: false, outcome: null };
  if (!relayOk) return { viaRelay: false, outcome: 'body_only' };
  return {
    viaRelay: true,
    outcome: presentedInBody === cookieRefreshToken ? 'already_cookie' : 'migrated',
  };
}

/**
 * The body of a refresh answer. A refresh that PRESENTED its token in the body (the legacy cohort) always gets the rotated pair back, relay lane
 * or not: DEPLOY SKEW. A storefront tab opened before this change (an open iOS tab, a resumed PWA) still runs the old script, which reads
 * `refreshToken` / `accessToken` from the answer and stores them; an answer without them would sign that person out. The relay lane adds
 * `migrated: true`: the new script sees it and drops its keys, the old script ignores it, and both stay signed in (the cookies are set either way).
 * Remove the pair from the relay answer when the 30-day telemetry (legacy_body_token_refresh) shows no `body_only` and no old-script traffic.
 * A cookie-only refresh never gets a token: an ambient cookie must not be able to read one (see the long note in the route).
 */
export function refreshAnswerData(input: {
  viaRelay: boolean;
  presentedInBody: boolean;
  tokens: { accessToken: string; refreshToken: string };
  csrfToken: string | undefined;
  staleBodyToken: boolean;
}): Record<string, unknown> {
  const { viaRelay, presentedInBody, tokens, csrfToken, staleBodyToken } = input;
  if (presentedInBody)
    return { ...tokens, csrfToken, refreshed: true, ...(viaRelay ? { migrated: true } : {}) };
  return { csrfToken, refreshed: true, ...(staleBodyToken ? { staleRefreshToken: true } : {}) };
}

/**
 * P1 (after #1499): the body of a login-type answer (POST /auth/login, /auth/mfa/verify, /auth/passkeys/authenticate/finish).
 * The session is the HttpOnly cookies those routes set; the pair must not ALSO sit in JSON that page script can read.
 *
 * The signal is the `Origin` header and nothing else: a browser page cannot omit it (every fetch/form POST carries one, `null` included)
 * and the storefront relay (`/api/v1`) always sets one (the browser's own, else the page host). So ANY Origin, a store host
 * (custom domain, `<slug>.ebda.app`, `<slug>.myebda.com`), the platform web origin or `null`, gets no tokens; only a request with no
 * Origin at all (a non-browser client, which no page script can impersonate) keeps the pair. A client-set opt-in header would NOT
 * be a guard on its own (script can set any header), and next to "no Origin" it adds nothing against script.
 * Only the two token keys are dropped; the user and the csrfToken stay. `csrfToken` is added only when the route minted one.
 */
export function sessionAnswerData<T extends { accessToken?: string; refreshToken?: string }>(
  result: T,
  input: { origin: string | undefined; csrfToken?: string }
): Record<string, unknown> {
  const { origin, csrfToken } = input;
  const extra = csrfToken === undefined ? {} : { csrfToken };
  if (origin === undefined) return { ...result, ...extra };
  const safe: Record<string, unknown> = { ...result };
  delete safe.accessToken;
  delete safe.refreshToken;
  return { ...safe, ...extra };
}

/**
 * OLD-BUNDLE SKEW. TODO(2027-01-15): remove (end of #1499's 30-day legacy window), tracked in the program register; no test fails on
 * that date. On a refresh that read one of these literals the answer carries `staleRefreshToken: true`, which both the pre-#1499 and the
 * current bundle use to drop the stored copy, so the rule ends by itself as tabs refresh.
 * A storefront bundle from before #1499 runs, on iOS WebKit, `localStorage.setItem('refreshToken', result.data.refreshToken)` after a
 * sign-in with no guard. Without the pair in the answer that stores the literal string "undefined" and posts it as the body token on
 * every refresh and logout; a body token that does not verify never rotates the cookie session (#1962), so that tab would be signed
 * out once its 30-minute access cookie expired. Reading those literals as "no body token" puts that tab on the plain cookie
 * lane (`{ refreshed, csrfToken }`, no token): exactly what a cookie-only refresh from any store origin already gets. It hands out
 * no token, so unlike returning the pair on an old-bundle guess it leaves nothing for current pages to read.
 */
export function presentedBodyToken(value: unknown): string | undefined {
  if (isStoredSentinel(value)) return undefined;
  return value as string | undefined;
}

/** True for the literal strings an old bundle stored in place of a token (see {@link presentedBodyToken}). */
export function isStoredSentinel(value: unknown): boolean {
  return value === 'undefined' || value === 'null';
}

export function relayMayInstallCookies(input: {
  verifiedHost: string | undefined;
  origin: string | undefined;
  production: boolean;
}): boolean {
  const { verifiedHost, origin, production } = input;
  if (!verifiedHost || !origin) return false;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (production && parsed.protocol !== 'https:') return false;
  return parsed.host.toLowerCase() === verifiedHost.toLowerCase();
}
