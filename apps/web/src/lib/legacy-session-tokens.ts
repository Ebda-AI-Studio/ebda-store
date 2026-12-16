/**
 * Row 765: the ONLY place the storefront touches a session token in localStorage, and only for people who already have one.
 *
 * History: iOS WebKit builds mirrored the refresh and access tokens into localStorage (#340) because the API cookie was third-party on a
 * merchant custom domain. Since STORE-QA-119 the browser talks to its own origin (`/api/v1` relay) and the session cookies are first-party,
 * HttpOnly and host-only, so nothing needs the mirror any more. New sessions NEVER write a token here (a login, register, or refresh response's
 * tokens are ignored by the client). tests/unit/web-no-token-in-localstorage.test.ts fails if any other file writes one.
 *
 * What is left is the migration of sessions that still hold a legacy token: the next refresh presents it once through the relay; when the API
 * answers `migrated: true` the cookies are installed and both keys are dropped. Until then (an API or relay that does not migrate, a network
 * error, a 429) the token is KEPT, and a rotation it received is stored again, because the server revoked the old one and keeping it would
 * trip reuse detection and sign the person out. Remove this module when the API's `legacy_body_token_refresh` log shows no `body_only`
 * and no `migrated` lines for 30 days.
 */
import { isIosWebkit } from '@ebda/shared';

const REFRESH_KEY = 'refreshToken';
const ACCESS_KEY = 'accessToken';

/** The legacy refresh token of a session that has not moved to cookies yet. Elsewhere than iOS a stored copy is residue and is removed. */
export function legacyRefreshToken(): string | null {
  if (typeof window === 'undefined') return null;
  if (isIosWebkit()) return localStorage.getItem(REFRESH_KEY);
  localStorage.removeItem(REFRESH_KEY);
  localStorage.removeItem(ACCESS_KEY);
  return null;
}

/** The legacy access token, sent as a Bearer only while the refresh token is still legacy (the cookie was never installed). */
export function legacyAccessToken(): string | null {
  if (typeof window === 'undefined') return null;
  if (!isIosWebkit() || localStorage.getItem(REFRESH_KEY) === null) {
    localStorage.removeItem(ACCESS_KEY);
    return null;
  }
  return localStorage.getItem(ACCESS_KEY);
}

export function dropLegacyTokens(): void {
  if (typeof window === 'undefined') return;
  localStorage.removeItem(REFRESH_KEY);
  localStorage.removeItem(ACCESS_KEY);
}

/** A rotation answered in the body to a session that still holds a legacy token: store it again (never starts a new legacy session). */
export function keepLegacyRotation(data: { refreshToken?: string; accessToken?: string }): void {
  if (typeof window === 'undefined' || localStorage.getItem(REFRESH_KEY) === null) return;
  if (data.refreshToken) localStorage.setItem(REFRESH_KEY, data.refreshToken);
  if (data.accessToken) localStorage.setItem(ACCESS_KEY, data.accessToken);
  else localStorage.removeItem(ACCESS_KEY);
}
