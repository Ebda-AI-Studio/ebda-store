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
