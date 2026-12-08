/**
 * Orders PWA — API helper.
 *
 * Ported verbatim (minus the admin-only MFA-redirect) from
 * apps/admin/src/lib/api.ts. The wire protocol is IDENTICAL — this is a focused
 * copy, not a forked contract. Auth is the Bearer-token path: the access token
 * lives in localStorage and is sent as `Authorization: Bearer`, because iOS
 * Safari/WebKit purges the cross-origin cookie for installed PWAs. The
 * HTTP-only cookie is still sent via credentials:'include' as a fallback for
 * browsers that can rely on it.
 *
 * The base URL comes from NEXT_PUBLIC_API_URL — the same Railway API the admin
 * and storefront use. No new endpoints are introduced by this app.
 */

import { hasSessionHintCookie, sessionHintCookieClears } from '@ebda/shared';
import {
  isAccountRefused,
  isClearSessionRefusal,
  isNotLastAccount,
  readMe,
  renewalOutcome,
  renewInTurn,
  requestsOfThisPage,
  SessionBusyError,
  takeSessionTurn,
} from '@ebda/ui/session-watch';
import { AccountsError, accountsLogout, accountsToken, establishApiSession } from './accounts';

export interface ApiResponse<T = unknown> {
  success: boolean;
  data?: T;
  error?: { code: string; message: string };
}

export interface ApiError {
  code: string;
  message: string;
  status: number;
}

export function getApiUrl(): string {
  return process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000';
}

/**
 * Single-flight transparent refresh-on-401. Concurrent 401s share ONE in-flight
 * /auth/refresh so we don't rotate the refresh-token family N times and trip
 * the API's reuse-detection.
 */
let refreshInFlight: Promise<string | null> | null = null;

/**
 * A refresh the server THROTTLED, as opposed to one it rejected.
 *
 * 429 and 401 are opposite facts about a session — "slow down" versus "you are
 * signed out" — and `if (!res.ok) return null` collapsed them into the second.
 * That answer is destructive here: the failed-refresh branch deletes
 * `accessToken` AND `refreshToken` from localStorage, and on the installed iOS
 * PWA that store holds the ONLY copy of the refresh token (the cross-origin
 * httpOnly cookie is unreliable — which is why this app asks for persistent
 * storage). A few seconds of rate-limit back-pressure therefore signed the
 * user out permanently, with nothing left to recover from.
 *
 * This is the third of three frontends. The first version of this fix landed
 * on admin and web only and left orders byte-identical to the bug — a
 * client-side auth fix on two of three surfaces is not a fix.
 */
export class RefreshThrottledError extends Error {
  constructor() {
    super('Refresh was rate-limited');
    this.name = 'RefreshThrottledError';
  }
}

/**
 * What a refresh attempt actually established about the session.
 *
 * Three outcomes, not two. `refreshAccessToken()` answers `string | null`, and
 * callers read `null` as "signed out" — right for a 401, wrong for a 429.
 */
export type RefreshOutcome = 'refreshed' | 'rejected' | 'throttled';

/** Run a refresh and name what it proved. */
export async function refreshSession(): Promise<RefreshOutcome> {
  return renewalOutcome(refreshAccessToken());
}

/**
 * Drop the locally stored session.
 *
 * Called ONLY for a 'rejected' outcome. This is not a cache eviction — on iOS
 * it is the end of the session — so it must never be the answer to
 * back-pressure.
 */
export function clearStoredSession(): void {
  if (typeof window === 'undefined') return;
  localStorage.removeItem('accessToken');
  localStorage.removeItem('refreshToken');
  // The session is over: nothing is left to refresh, so the next anonymous
  // mount must not read as a session worth probing (#2163) — every piece of
  // evidence goes, or a dead session buys one doomed refresh per page load.
  localStorage.removeItem(SESSION_MARKER_KEY);
  localStorage.removeItem('csrfToken');
  if (typeof document !== 'undefined') {
    for (const c of sessionHintCookieClears()) document.cookie = c;
  }
}

/** Remove what this browser keeps for the person before, so the next one does not inherit it. */
export function forgetPerson(): void {
  try {
    for (const key of ['csrfToken', 'force-orders-selectedStoreId']) localStorage.removeItem(key);
  } catch {
    /* storage unavailable: nothing was kept */
  }
}

/**
 * How a throttled refresh is waited out before the caller gives up.
 *
 * Preserving the credential is only half an answer: on the mount path the
 * provider needs to stay unauthenticated-but-loading, not unauthenticated,
 * or the redirect effect routes to /login anyway while the user holds a
 * perfectly good session. This retry happens INSIDE checkAuth, so `isLoading`
 * stays true throughout it and the redirect cannot fire mid-retry.
 *
 * ONE retry here, and it is deliberately not a recovery from a real throttle
 * by itself — see `checkSessionWithMountRetries` below, which wraps this in a
 * further bounded ladder at the whole-session-check level (#1782), so a
 * mount-time throttle gets more than one chance before the caller gives up.
 *
 * Both buckets it waits on are FIXED 15-minute windows backed by a
 * rate-limit-redis counter, so once a caller is over the cap every request
 * for the rest of the window 429s. No ladder — at this layer or the outer one
 * — can be long enough to reliably cross that boundary without the spinner
 * itself becoming the problem; what retrying buys is the case it can actually
 * win — a request that lands on the wrong side of a window boundary, or loses
 * a moment of Redis contention.
 *
 * The recovery from a genuine, still-throttled-after-retries throttle is that
 * the CREDENTIAL SURVIVES: `clearStoredSession` is never called on this
 * outcome, so once the window turns over the user signs back in without a
 * password — on the next full page load of a protected route, or now also on
 * /login itself (previously a dead end; see #1814 and the login page's
 * already-signed-in redirect). No reload is needed for it: while the answer stays
 * unknown, AuthProvider keeps asking with growing pauses (`useSessionWatch`) and
 * never routes to /login for it.
 */
export const THROTTLE_RETRY_DELAYS_MS = [1_500] as const;

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/** Refresh, waiting out a throttle rather than reporting it as a sign-out. */
export async function refreshSessionWaitingOutThrottle(): Promise<RefreshOutcome> {
  let outcome = await refreshSession();
  for (const delay of THROTTLE_RETRY_DELAYS_MS) {
    if (outcome !== 'throttled') break;
    await sleep(delay);
    outcome = await refreshSession();
  }
  return outcome;
}

/**
 * Session generation — bumped by every login and every logout.
 *
 * A session check is two to twelve sequential round trips (up to ~21s on the
 * mount ladder below), and nothing used to tie its answer to the session it
 * was asked about. A check that started before a login could land after it
 * and run `clearStoredSession()` over the tokens the login had just written
 * (#2161); one that started before a logout could land after it and
 * re-populate `user` from cookies the logout was about to kill (#2165). A
 * check captures the generation when it starts and, if it has moved by the
 * time an answer arrives, reports `superseded` and touches nothing.
 */
let sessionGeneration = 0;

export function bumpSessionGeneration(): number {
  sessionGeneration += 1;
  return sessionGeneration;
}

/** A `GET /auth/me` outcome, named the same three ways as a refresh — plus
 *  the two answers that say nothing about the session at all. */
export type SessionCheckResult =
  | { status: 'authenticated'; user: unknown }
  | { status: 'signed-out' }
  | { status: 'throttled' }
  /** `/auth/me` failed for a reason that is not "you are signed out" — a
   *  5xx during a deploy, a 404 from a mis-routed edge. Leave `user` as it is
   *  (#2096): only a 401 followed by a rejected refresh ends a session. */
  | { status: 'unavailable' }
  /** A login, a logout or a newer check happened while this one ran; its
   *  answer is about a session that no longer exists. Apply nothing. */
  | { status: 'superseded' };

export interface SessionCheckOptions {
  /** The caller's own staleness signal (e.g. "a newer check has started").
   *  Combined with the session generation. */
  isCurrent?: () => boolean;
  /** One renewal at most: the caller (the session watch) has its own pauses. */
  once?: boolean;
  /** False = only read who is signed in (the retries on /login): nothing is renewed and nothing stored is removed. */
  mayRenew?: boolean;
}

/**
 * A logout the server may not have received.
 *
 * `logout()` used to treat `POST /auth/logout` as best-effort. When it never
 * reached the API (shop-floor wifi, an installed PWA on a shared tablet) the
 * cookies and the refresh token stayed live, and the very next session check
 * — which now runs on /login too (#1814) — read `/auth/me` 200 and signed the
 * staff member straight back in (#2160). The marker is written BEFORE the
 * request and removed only when the server confirms it; while it is present a
 * session check re-sends the logout instead of restoring anything, and only
 * an explicit login (`clearPendingLogout`) lifts it.
 *
 * The value is the iOS refresh token the logout has to revoke (empty on the
 * cookie path, where the server reads the cookie) — the same value that was
 * already in localStorage a moment earlier.
 */
const PENDING_LOGOUT_KEY = 'pendingLogout';

export function isLogoutPending(): boolean {
  return typeof window !== 'undefined' && localStorage.getItem(PENDING_LOGOUT_KEY) !== null;
}

export function clearPendingLogout(): void {
  if (typeof window === 'undefined') return;
  localStorage.removeItem(PENDING_LOGOUT_KEY);
}

async function postLogout(
  apiUrl: string,
  refreshToken: string | null,
  signal: AbortSignal
): Promise<boolean> {
  // BOTH ends must confirm: the identity service (revokes the session for every Ebda product) and the Store API (clears its
  // cookie). A logout that reached only one is "pending" and is re-sent.
  const results = await Promise.all([
    accountsLogout(undefined, signal).then(
      () => true,
      () => false
    ),
    (async () => {
      try {
        const res = await fetch(`${apiUrl}/auth/logout`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refreshToken }),
          signal,
        });
        return res.ok;
      } catch {
        return false;
      }
    })(),
  ]);
  return results.every(Boolean);
}

/**
 * End the session authoritatively. Bumps the generation (so an in-flight
 * check cannot restore it), records the logout as pending, and clears the
 * marker only on a confirmed server answer. Returns whether the server
 * confirmed it.
 */
export async function performLogout(apiUrl: string, refreshToken: string | null): Promise<boolean> {
  bumpSessionGeneration();
  if (typeof window !== 'undefined') localStorage.setItem(PENDING_LOGOUT_KEY, refreshToken ?? '');
  return sendPendingLogout(apiUrl);
}

/** Send the pending sign-out in its own turn: it clears cookies, so it may not cross a renewal or a newer sign-in. */
async function sendPendingLogout(apiUrl: string): Promise<boolean> {
  try {
    return await takeSessionTurn('sign-out', async signal => {
      const token = typeof window !== 'undefined' ? localStorage.getItem(PENDING_LOGOUT_KEY) : '';
      if (token === null) return true; // somebody signed in while this one waited
      const confirmed = await postLogout(apiUrl, token || null, signal);
      if (confirmed) clearPendingLogout();
      return confirmed;
    });
  } catch (error) {
    if (error instanceof SessionBusyError) return false; // it stays pending
    throw error;
  }
}

/**
 * The mount-time session check: `GET /auth/me`, and on a 401 wait out a
 * throttle (`refreshSessionWaitingOutThrottle`) before deciding. Exported as
 * a plain function — network calls only, no component state — so the
 * decision logic is unit-testable without rendering `AuthProvider`: this repo
 * has no jsdom (Ruling P2-B2-2 / P2-B2-7).
 *
 * Only a 401 followed by a REJECTED refresh, or a 404 (the user row is
 * gone, #2283), is `signed-out`. A 429 on
 * `/auth/me` is `throttled` (the mount ladder retries it); any other non-ok
 * answer is `unavailable` and leaves the caller's state alone (#2096). Every
 * destructive step re-checks the generation first (#2161).
 */
export async function checkSession(
  apiUrl: string,
  options: SessionCheckOptions = {}
): Promise<SessionCheckResult> {
  const generation = sessionGeneration;
  const stale = () =>
    generation !== sessionGeneration || (options.isCurrent ? !options.isCurrent() : false);

  if (isLogoutPending()) {
    await sendPendingLogout(apiUrl);
    return stale() ? { status: 'superseded' } : { status: 'signed-out' };
  }

  const first = await readMe(apiUrl);
  if (stale()) return { status: 'superseded' };
  // The Store cookie is not the one of the last sign-in in this browser: the identity service decides who it is.
  const isLeftover = first.user !== null && isNotLastAccount(first.user);
  if (first.user && !isLeftover) {
    markSessionEvidence();
    return { status: 'authenticated', user: first.user };
  }
  // No session was ever here: nothing to wait out and nothing to refresh, so
  // neither the mount ladder nor a credential-less /auth/refresh runs (#2163).
  if (first.status === 429) {
    return hasSessionEvidence() ? { status: 'throttled' } : { status: 'signed-out' };
  }
  // Our API answering 404 is AuthService.getProfile saying the user row is
  // gone — a definitive answer about the identity, not an outage (#2283).
  // Nothing is left to refresh, so the session ends here. A mis-routed 404
  // from the edge carries no API error body and stays `unavailable`.
  // A 403 with our own error body (the account may not be used) is as definitive.
  if (isAccountRefused(first)) {
    clearStoredSession();
    return { status: 'signed-out' };
  }
  if (first.status !== 401 && !isLeftover) return { status: 'unavailable' };
  if (options.mayRenew === false) return { status: 'signed-out' };
  if (!hasSessionEvidence() && !claimSessionProbe()) return { status: 'signed-out' };

  const outcome = await (options.once ? refreshSession() : refreshSessionWaitingOutThrottle());
  if (stale()) return { status: 'superseded' };
  if (outcome === 'refreshed') {
    const retry = await readMe(apiUrl);
    if (stale()) return { status: 'superseded' };
    if (retry.user) {
      markSessionEvidence();
      return { status: 'authenticated', user: retry.user };
    }
    if (retry.status === 429) return { status: 'throttled' };
    if (retry.status !== 401 && !isAccountRefused(retry)) return { status: 'unavailable' };
    clearStoredSession();
    return { status: 'signed-out' };
  }
  if (outcome === 'rejected') {
    clearStoredSession();
    return { status: 'signed-out' };
  }
  // Still 'throttled': the server said "slow down", not "you are signed
  // out" — leave the credential alone (see refreshSessionWaitingOutThrottle).
  return { status: 'throttled' };
}

/**
 * How a persistently-throttled mount check is waited out before the caller
 * gives up. `THROTTLE_RETRY_DELAYS_MS` waits out a request-level blip inside
 * ONE refresh; this is one layer up — bounded retries of the WHOLE session
 * check, so a mount that lands on a throttle gets the same "wrong side of a
 * window boundary" chance instead of being kicked straight to a login screen
 * while holding a perfectly good refresh token (#1782).
 *
 * `isLoading` stays true across this whole call (see `auth.tsx`'s
 * `checkAuth`), so the redirect-to-/login effect cannot fire mid-retry. If
 * every attempt is still throttled after the budget, the caller keeps the
 * session as "unknown" and goes on with the session watch (growing pauses, one
 * tab at a time) instead of landing on /login, rather than this loop growing to
 * cover the full 15-minute window.
 */
export const MOUNT_RETRY_DELAYS_MS = [5_000, 5_000, 5_000] as const;

export async function checkSessionWithMountRetries(
  apiUrl: string,
  options: SessionCheckOptions = {}
): Promise<SessionCheckResult> {
  // A superseded ladder stops at its next sleep instead of running its whole
  // budget (#2165): each navigation on the orders PWA starts a new check, and
  // three overlapping ~21s ladders used to post up to 24 refreshes and race
  // each other (and a logout) to setUser.
  const generation = sessionGeneration;
  const stale = () =>
    generation !== sessionGeneration || (options.isCurrent ? !options.isCurrent() : false);
  let result = await checkSession(apiUrl, options);
  for (const delay of MOUNT_RETRY_DELAYS_MS) {
    if (result.status !== 'throttled') break;
    await sleep(delay);
    if (stale()) return { status: 'superseded' };
    result = await checkSession(apiUrl, options);
  }
  return result;
}

/**
 * The iOS-only refresh-token read, which also REMOVES the legacy copy on every
 * other browser (#2034). Writes are iOS-gated, so a value found elsewhere is
 * residue from before the gate: a 365-day credential in JS-readable storage
 * that is never read or sent again. Mirrors apps/web/src/lib/api.ts.
 */
export function readStoredRefreshToken(ios: boolean): string | null {
  if (typeof window === 'undefined') return null;
  if (ios) return localStorage.getItem('refreshToken');
  localStorage.removeItem('refreshToken');
  return null;
}

/**
 * Evidence that a session ever existed in this browser (#2095, #2163).
 *
 * The mount check runs on EVERY route, /login included, and an anonymous
 * visitor's `GET /auth/me` 401 used to be followed by a credential-less
 * `POST /auth/refresh`. express-rate-limit counts that request against the
 * SHARED `<ip>-refresh-anon` bucket and the IP-wide backstop before the route
 * can answer, so staff reloading the login page behind one office/carrier IP
 * drained the budget the signed-in sessions on that IP renew from — and once
 * it was throttled, the mount ladder multiplied each load into 4 × /auth/me +
 * 8 × /auth/refresh. Same gate as apps/web (`hasSessionEvidence`).
 *
 * Evidence: the marker written on every authenticated answer, a stored token
 * (iOS mirrors them), or the admin's `ebda-session=1` hint cookie.
 */
const SESSION_MARKER_KEY = 'hadSession';

export function markSessionEvidence(): void {
  if (typeof window === 'undefined') return;
  localStorage.setItem(SESSION_MARKER_KEY, '1');
}

export function hasSessionEvidence(): boolean {
  if (typeof window === 'undefined') return false;
  if (
    localStorage.getItem(SESSION_MARKER_KEY) !== null ||
    localStorage.getItem('refreshToken') !== null ||
    localStorage.getItem('accessToken') !== null ||
    localStorage.getItem('csrfToken') !== null
  ) {
    return true;
  }
  return typeof document !== 'undefined' && hasSessionHintCookie(document.cookie);
}

/**
 * One evidence-free refresh per TAB (web's #2164 answer): Safari ITP can evict
 * localStorage while the server's refresh cookie survives, so a real session
 * with no local evidence still gets one chance per tab — sessionStorage keeps
 * it to one across reloads. No sessionStorage means no probe.
 */
const SESSION_PROBE_KEY = 'authProbe';

function claimSessionProbe(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const ss = window.sessionStorage;
    if (!ss || ss.getItem(SESSION_PROBE_KEY) !== null) return false;
    ss.setItem(SESSION_PROBE_KEY, '1');
    return true;
  } catch {
    return false;
  }
}

/** Told when a request or a renewal got no clear answer, so AuthProvider can check the session while a page is open. */
let sessionDoubtListener: (() => void) | null = null;

export function setSessionDoubtListener(listener: (() => void) | null): void {
  sessionDoubtListener = listener;
}

export function refreshAccessToken(): Promise<string | null> {
  if (refreshInFlight) return refreshInFlight;

  refreshInFlight = (async (): Promise<string | null> => {
    if (typeof window === 'undefined') return null;
    // The session lives at the shared identity service (accounts.ebda.app, Rulings ID-1/ID-2): ask it for a fresh 15 minute
    // Store token with its own HttpOnly cookie, then exchange the token for the Store API's cookie. Nothing credential-like
    // is kept in JS. (The evidence / per-tab-probe gate for anonymous visitors (#2163) stays in the callers, as before.)
    try {
      // Both steps in one turn: no sign-in of this browser can come in between, and no answer of this renewal after it.
      const grant = await renewInTurn({
        token: signal => accountsToken(signal),
        exchange: (token, signal) => establishApiSession(token, signal),
        done: markSessionEvidence,
      });
      return grant ? grant.access_token : null;
    } catch (error) {
      // A clear refusal means there is no session to keep.
      if (error instanceof AccountsError && isClearSessionRefusal(error.status, error.code)) {
        return null;
      }
      // A throttle, an outage or no answer at all (offline, DNS, aborted fetch) is not "signed out": it must reach the caller
      // or the credential-clear fires anyway.
      sessionDoubtListener?.();
      throw new RefreshThrottledError();
    }
  })().finally(() => {
    refreshInFlight = null;
  });

  return refreshInFlight;
}

export async function apiRequest<T = unknown>(
  endpoint: string,
  options: RequestInit = {}
): Promise<{ data: T | null; error: ApiError | null }> {
  const url = endpoint.startsWith('http') ? endpoint : `${getApiUrl()}${endpoint}`;

  const requests = requestsOfThisPage();
  const buildHeaders = (): Record<string, string> => {
    const method = (options.method || 'GET').toUpperCase();
    const csrfHeaders: Record<string, string> = {};
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
      const csrfToken = typeof window !== 'undefined' ? localStorage.getItem('csrfToken') : null;
      if (csrfToken) csrfHeaders['X-CSRF-Token'] = csrfToken;
    }

    const authHeaders: Record<string, string> = {};
    if (typeof window !== 'undefined') {
      const accessToken = localStorage.getItem('accessToken');
      if (accessToken) authHeaders.Authorization = `Bearer ${accessToken}`;
    }

    return {
      'Content-Type': 'application/json',
      ...authHeaders,
      ...csrfHeaders,
      ...(options.headers as Record<string, string>),
    };
  };

  try {
    let response = await requests.send(url, {
      ...options,
      credentials: 'include',
      headers: buildHeaders(),
    });

    if (
      response.status === 401 &&
      requests.mayAct() &&
      !endpoint.startsWith('/auth/') &&
      typeof window !== 'undefined'
    ) {
      // A throttled refresh is not a failed one, but there is nothing this
      // call site can do with that distinction beyond NOT retrying: the
      // original 401 is returned and the session is left intact.
      let newToken: string | null = null;
      try {
        newToken = await refreshAccessToken();
      } catch (error) {
        if (!(error instanceof RefreshThrottledError)) throw error;
      }
      if (newToken) {
        response = await requests.send(url, {
          ...options,
          credentials: 'include',
          headers: buildHeaders(),
        });
      }
    }

    let data: ApiResponse<T>;
    try {
      data = await response.json();
    } catch {
      if (!response.ok) {
        return {
          data: null,
          error: {
            code: 'PARSE_ERROR',
            message: `Server returned non-JSON response with status ${response.status}`,
            status: response.status,
          },
        };
      }
      return { data: null, error: null };
    }

    if (!response.ok) {
      return {
        data: null,
        error: {
          code: data.error?.code || 'SERVER_ERROR',
          message: data.error?.message || `Request failed with status ${response.status}`,
          status: response.status,
        },
      };
    }

    return { data: data.data as T, error: null };
  } catch (error) {
    // A request its own page cancelled says nothing about the connection.
    if (!options.signal?.aborted) sessionDoubtListener?.();
    return {
      data: null,
      error: {
        code: 'NETWORK_ERROR',
        message: error instanceof Error ? error.message : 'Network request failed',
        status: 0,
      },
    };
  }
}

/**
 * `headers` carries extra request headers; a typed search term goes in `X-Search-Query`
 * (`searchQueryHeaders` from @ebda/shared), never in the URL (Ruling SEARCH-P2-9).
 */
export async function apiGet<T = unknown>(
  endpoint: string,
  headers?: Record<string, string>,
  signal?: AbortSignal
) {
  const init: RequestInit = { method: 'GET' };
  if (headers) init.headers = headers;
  if (signal) init.signal = signal;
  return apiRequest<T>(endpoint, init);
}

export async function apiPost<T = unknown>(endpoint: string, body?: unknown) {
  return apiRequest<T>(endpoint, {
    method: 'POST',
    body: body ? JSON.stringify(body) : undefined,
  });
}

export async function apiPut<T = unknown>(endpoint: string, body?: unknown) {
  return apiRequest<T>(endpoint, {
    method: 'PUT',
    body: body ? JSON.stringify(body) : undefined,
  });
}
