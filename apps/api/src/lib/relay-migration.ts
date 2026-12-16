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
