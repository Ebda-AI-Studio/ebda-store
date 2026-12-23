/**
 * Admin App API Helper Utilities
 *
 * Pattern: Functional helpers (apiGet, apiPost, apiPut, apiPatch, apiDelete)
 * that wrap the base `apiRequest` function with standardized error handling.
 *
 * Base URL comes from `getApiUrl()` which reads NEXT_PUBLIC_API_URL.
 * Authentication is handled via HTTP-only cookies set by the API on
 * login/register. All requests include `credentials: 'include'` so the
 * browser automatically sends the cookie -- no manual token management.
 *
 * Usage:
 *   import { apiGet, apiPost } from '@/lib/api';
 *   const { data, error } = await apiGet<MyType>('/api/v1/stores');
 *   const { data, error } = await apiPost<MyType>('/api/v1/stores', body);
 *
 * Note: The web (storefront) app uses a different pattern -- a class-based
 * ApiClient instance exported from apps/web/src/lib/api.ts. The two patterns
 * are intentionally kept separate because the storefront includes additional
 * session IDs and store IDs in headers.
 */

import { resolveErrorMessage } from './error-messages';
import { hasSessionHintCookie, sessionHintCookieClears } from '@ebda/shared';
import {
  PLAN_GATE_FALLBACK,
  RAW_PLAN_GATE_MESSAGES,
  PERMISSION_DENIED_FALLBACK,
  RAW_STATUS_MESSAGE,
  isPlanGateError,
} from './route-feature-gates';
import { registerPlanGate } from './plan-gate-registry';
import { linkRefusal } from './link-refusal';
import {
  isAccountRefused,
  isClearSessionRefusal,
  isNotLastAccount,
  PENDING_LOGOUT_KEY,
  readMe,
  renewalOutcome,
  renewInTurn,
  requestsOfThisPage,
  sendPendingLogout,
  startLogout,
} from '@ebda/ui/session-watch';
import { AccountsError, accountsLogout, accountsToken, establishApiSession } from './accounts';
import { armProactiveRefresh, disarmProactiveRefresh, grantExpiryMs } from './proactive-refresh';
import { FOCUS_MODE_STORAGE_KEY } from './focus-mode-key';
import { handleSessionEnded } from './session-ended';
import { bodyIsResendable, requestStepUp } from './step-up';
import { isImpersonationSession, tokenSubject } from './token-claims';

export interface ApiResponse<T = unknown> {
  success: boolean;
  data?: T;
  error?: {
    code: string;
    message: string;
    /** Structured extra data alongside the message — Zod validation's
     *  `{ field: string[] }` issue map, or a route-specific payload like
     *  bundle.routes.ts's `PRICE_NOT_ALLOCATABLE`'s `{ suggested: number }`.
     *  Shape depends on `code`; callers narrow it themselves. */
    details?: Record<string, unknown>;
  };
}

/**
 * Some legacy endpoints return list payloads as `T[]` directly while others
 * wrap them as `{ data: T[] }`. `unwrapList` accepts either shape and returns
 * the array (or `[]` if neither matches). Use this instead of casting through
 * `as any` when the caller can't be certain which variant the endpoint emits.
 */
export function unwrapList<T>(value: unknown): T[] {
  if (Array.isArray(value)) return value as T[];
  if (value && typeof value === 'object' && 'data' in value) {
    const inner = (value as { data: unknown }).data;
    if (Array.isArray(inner)) return inner as T[];
  }
  return [];
}

/**
 * Symmetrical helper for object payloads that may be wrapped as `{ data: T }`
 * or returned bare. Returns `null` when no usable object is present.
 */
export function unwrapObject<T extends object>(value: unknown): T | null {
  if (value && typeof value === 'object') {
    if ('data' in value) {
      const inner = (value as { data: unknown }).data;
      if (inner && typeof inner === 'object') return inner as T;
    }
    return value as T;
  }
  return null;
}

export interface ApiError {
  code: string;
  message: string;
  status: number;
  /** See `ApiResponse['error']['details']` — forwarded through unparsed so
   *  callers that need route-specific structured data (e.g. bundle saves'
   *  `PRICE_NOT_ALLOCATABLE` -> `{ suggested: number }`) don't have to
   *  bypass this envelope parser to get at it. */
  details?: Record<string, unknown>;
}

/**
 * Get the base API URL
 */
export function getApiUrl(): string {
  return process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000';
}

/**
 * Transparent refresh-on-401 (matches the storefront ApiClient).
 *
 * The access token is now short-lived (30 min). When a protected request
 * 401s mid-session we silently exchange the long-lived refresh token for a
 * fresh access+refresh pair via /auth/refresh and retry the original request
 * once — the merchant never sees a logout. Rotation means the response
 * returns a NEW refresh token; we mirror both into localStorage ONLY on
 * iOS/iPadOS WebKit (Bearer path). On all other browsers the httpOnly
 * refresh cookie is rotated server-side and returned tokens are kept
 * in-memory only (not persisted to localStorage). The HTTP-only refresh
 * cookie is always rotated server-side in parallel for both paths.
 *
 * Single-flight: concurrent 401s share ONE in-flight refresh promise so we
 * don't fire N parallel /auth/refresh calls (which would rotate the family
 * N times and trip reuse-detection on all but the first).
 */
let refreshInFlight: Promise<string | null> | null = null;

/**
 * A refresh the server THROTTLED, as opposed to one it rejected.
 *
 * 429 and 401 are opposite facts about a session — one says "slow down", the
 * other says "you are signed out" — and `if (!res.ok) return null` collapsed
 * them into the second. The consequence was not cosmetic: on a 429,
 * `checkAuth` cleared `accessToken` AND `refreshToken` from localStorage,
 * and on the iOS PWA that store holds the only copy of the refresh token.
 * A transient throttle after a deploy therefore signed the user out
 * permanently, with nothing to recover from.
 */
export class RefreshThrottledError extends Error {
  constructor() {
    super('Refresh was rate-limited');
    this.name = 'RefreshThrottledError';
  }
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
import { MFA_REDIRECT_NOTE_KEY } from './mfa-redirect-note';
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

let lastGrant: { token: string; expiresAt: number } | null = null;
/** Whose session this page is signed in as (the `sub` of the grant it signed in with): a refresh may never switch it. */
let signedInSubject: string | null = null;

/** Remember the newest grant and schedule the next renewal ~60 s before it expires (P0 logout audit). */
export function rememberGrant(grant: { access_token: string; expires_at?: number }): void {
  const expiresAt = grantExpiryMs(grant);
  lastGrant = { token: grant.access_token, expiresAt };
  signedInSubject = tokenSubject(grant.access_token) ?? signedInSubject;
  if (typeof window !== 'undefined') {
    armProactiveRefresh(expiresAt, { refresh: () => refreshAccessToken() });
  }
}

/** A token with at least `minTtlMs` left: the cached one, else a refresh. null = the session is gone. */
export async function getFreshAccessToken(minTtlMs = 60_000): Promise<string | null> {
  if (lastGrant && lastGrant.expiresAt - Date.now() > minTtlMs) return lastGrant.token;
  return refreshAccessToken();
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
        // The identity cookie is shared by every tab: if it now belongs to a DIFFERENT account than this page signed in as, never
        // re-establish the Store session for it (the UI would show one person and act as another). Visible session end instead.
        isMine: token => {
          if (!signedInSubject || tokenSubject(token) === signedInSubject) return true;
          handleSessionEnded();
          return false;
        },
        exchange: (token, signal) => establishApiSession(token, signal),
        done: fresh => {
          markSessionEvidence();
          rememberGrant(fresh);
        },
      });
      return grant ? grant.access_token : null;
    } catch (error) {
      if (error instanceof AccountsError) {
        // 401 NO_SESSION: the session is gone for good (password changed, signed out elsewhere). Say so and leave once,
        // but ONLY when this page had a signed-in session that was revoked mid-use (`lastGrant`): the first-load session
        // check and calls that straggle in after a deliberate sign-out are not "your session ended".
        if (error.status === 401 && error.code === 'NO_SESSION') {
          if (lastGrant) handleSessionEnded();
          return null;
        }
        // 401 REAUTH_REQUIRED: a platform administrator's sign-in is older than the Ruling ID-15 limit (30 days). Only a real,
        // signed-in admin session gets this answer (never an anonymous visitor), so say so even on a first-load check and come
        // back to this page after the fresh sign-in, instead of a silent drop to the sign-in page.
        if (error.status === 401 && error.code === 'REAUTH_REQUIRED') {
          handleSessionEnded(undefined, 'reauth');
          return null;
        }
        // Any other clear refusal means there is no session to keep.
        if (isClearSessionRefusal(error.status, error.code)) return null;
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

/** After a change at the identity service: bring the Store profile up to date with a renewal that starts after the change. */
export async function renewStoreSession(): Promise<void> {
  await refreshInFlight?.catch(() => undefined);
  await refreshAccessToken().catch(() => undefined);
}

/** Another account signed in: drop the token and the timer of this page. What is stored belongs to the other person now. */
export function dropPageSession(): void {
  bumpSessionGeneration();
  disarmProactiveRefresh();
  lastGrant = null;
  signedInSubject = null;
}

/** Remove what this browser keeps for the person before, so the next one does not inherit it. */
export function forgetPerson(): void {
  forgetAssistant();
  try {
    for (const key of ['csrfToken', 'selectedStoreId', FOCUS_MODE_STORAGE_KEY])
      localStorage.removeItem(key);
  } catch {
    /* storage unavailable: nothing was kept */
  }
}

/**
 * What a refresh attempt actually established about the session.
 *
 * Three outcomes, not two. `refreshAccessToken()` answers `string | null`,
 * and callers read `null` as "signed out" — which is right for a 401 and
 * wrong for a 429. Collapsing them is what let a rate-limited refresh trigger
 * the credential wipe below.
 */
export type RefreshOutcome = 'refreshed' | 'rejected' | 'throttled';

/** Run a refresh and name what it proved. */
export async function refreshSession(): Promise<RefreshOutcome> {
  return renewalOutcome(refreshAccessToken());
}

function forgetAssistant(): void {
  try {
    for (const k of Object.keys(sessionStorage))
      if (k.startsWith('assistant.conversation.')) sessionStorage.removeItem(k);
  } catch {
    /* storage unavailable: nothing was kept */
  }
}

/**
 * Drop the locally stored session.
 *
 * Called ONLY for a 'rejected' outcome. On the iOS PWA `refreshToken` in
 * localStorage is the only copy there is — the httpOnly cookie is unreliable
 * for installed PWAs — so this is not a cache eviction, it is the end of the
 * session, and it must never be the answer to back-pressure.
 */
export function clearStoredSession(): void {
  if (typeof window === 'undefined') return;
  disarmProactiveRefresh();
  lastGrant = null;
  signedInSubject = null;
  localStorage.removeItem('accessToken');
  localStorage.removeItem('refreshToken');
  // The session is over: nothing is left to refresh, so the next anonymous
  // mount must not read as a session worth probing (#2163) — every piece of
  // evidence goes, or a dead session buys one doomed refresh per page load.
  localStorage.removeItem(SESSION_MARKER_KEY);
  localStorage.removeItem('csrfToken');
  // The assistant's conversation ids belong to the person who is leaving (a shared shop computer: the next sign-in must not inherit them).
  forgetAssistant();
  if (typeof document !== 'undefined') {
    for (const c of sessionHintCookieClears()) document.cookie = c;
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
export function isLogoutPending(): boolean {
  return typeof window !== 'undefined' && localStorage.getItem(PENDING_LOGOUT_KEY) !== null;
}

export function clearPendingLogout(): void {
  if (typeof window === 'undefined') return;
  localStorage.removeItem(PENDING_LOGOUT_KEY);
}

/**
 * End the session authoritatively. Bumps the generation (so an in-flight
 * check cannot restore it), records the logout as pending, and clears the
 * marker only on a confirmed server answer. Returns whether the server
 * confirmed it.
 */
export async function performLogout(apiUrl: string, refreshToken: string | null): Promise<boolean> {
  bumpSessionGeneration();
  return startLogout(apiUrl, refreshToken, signal => accountsLogout(undefined, signal));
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
    await sendPendingLogout(apiUrl, signal => accountsLogout(undefined, signal));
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
  // A Store session of another account is evidence by itself: somebody signed in on another Ebda page and came back here.
  if (!isLeftover && !hasSessionEvidence() && !claimSessionProbe()) return { status: 'signed-out' };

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
 * Make an API request with proper error handling.
 * Authentication is handled automatically via the HTTP-only cookie sent
 * by the browser when `credentials: 'include'` is set.
 */
/** Fired after a successful write to a store resource: "needs attention" refetches so a fixed issue clears its badge at once. */
export const ATTENTION_REFRESH_EVENT = 'ebda:attention-refresh';

export async function apiRequest<T = unknown>(
  endpoint: string,
  options: RequestInit & { quietUpsell?: boolean } = {}
): Promise<{ data: T | null; error: ApiError | null }> {
  const requests = requestsOfThisPage();
  const startedAt = Date.now();
  let result = await apiRequestInner<T>(endpoint, options);
  // TEN-4 / Ruling STEP-UP-KEEP-SESSION-1: confirm in place (one shared prompt), then retry this request ONCE. Never a logout.
  if (
    typeof window !== 'undefined' &&
    result.error?.code === 'STEP_UP_REQUIRED' &&
    result.error.status === 403
  ) {
    // A support "view as" session has no auth_time, so the guarded routes always ask; the password they would ask for is the
    // MERCHANT's. Never prompt: say it is unavailable while viewing as, and leave the session as it is.
    if (isImpersonationSession()) {
      return {
        data: null,
        error: {
          code: 'IMPERSONATION_FORBIDDEN',
          message: resolveErrorMessage({
            code: 'IMPERSONATION_FORBIDDEN',
            status: 403,
            serverMessage: '',
            locale: adminUiLocale(),
          }),
          status: 403,
        },
      };
    }
    const outcome = await requestStepUp(startedAt);
    if (outcome === 'confirmed' && requests.mayAct()) {
      result = bodyIsResendable(options.body)
        ? await apiRequestInner<T>(endpoint, options)
        : {
            data: null,
            error: {
              code: 'STEP_UP_CONFIRMED_RETRY',
              message: resolveErrorMessage({
                code: 'STEP_UP_CONFIRMED_RETRY',
                status: 403,
                serverMessage: '',
                locale: adminUiLocale(),
              }),
              status: 403,
            },
          };
    }
  }
  const method = (options.method || 'GET').toUpperCase();
  if (
    method !== 'GET' &&
    !result.error &&
    typeof window !== 'undefined' &&
    /\/stores\/|\/payment-settings\/|\/billing/.test(endpoint)
  ) {
    window.dispatchEvent(new Event(ATTENTION_REFRESH_EVENT));
  }
  return result;
}

async function apiRequestInner<T = unknown>(
  endpoint: string,
  options: RequestInit & {
    /** An optional widget call: a plan 402/403 must not open the upgrade dialog (the widget just hides). */
    quietUpsell?: boolean;
  } = {}
): Promise<{ data: T | null; error: ApiError | null }> {
  const url = endpoint.startsWith('http') ? endpoint : `${getApiUrl()}${endpoint}`;

  // Build the request headers fresh each call so a retry after a token
  // refresh picks up the new Bearer + CSRF token from localStorage.
  const requests = requestsOfThisPage();
  const buildHeaders = (): Record<string, string> => {
    const method = (options.method || 'GET').toUpperCase();
    const csrfHeaders: Record<string, string> = {};
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
      const csrfToken = typeof window !== 'undefined' ? localStorage.getItem('csrfToken') : null;
      if (csrfToken) {
        csrfHeaders['X-CSRF-Token'] = csrfToken;
      }
    }

    // Bearer token from localStorage. The HTTP-only cookie is the primary
    // auth path for browsers, but iOS Safari/WebKit purges third-party
    // cookies aggressively for installed PWAs (the admin is at
    // store.ebda.app, the API at api.ebda.app —
    // a third-party cookie from WebKit's perspective). Sending the token
    // explicitly in the Authorization header keeps the iOS admin PWA
    // signed in even after WebKit drops the cookie. The API's auth
    // middleware (apps/api/src/middleware/auth.ts) accepts either.
    const authHeaders: Record<string, string> = {};
    if (typeof window !== 'undefined') {
      const accessToken = localStorage.getItem('accessToken');
      if (accessToken) {
        authHeaders.Authorization = `Bearer ${accessToken}`;
      }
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

    // Transparent refresh-on-401: the access token is short-lived, so an
    // expired one gets silently swapped for a fresh pair and the request is
    // retried ONCE. Skip /auth/ endpoints to avoid a refresh→401→refresh loop.
    if (
      response.status === 401 &&
      requests.mayAct() &&
      !endpoint.startsWith('/auth/') &&
      typeof window !== 'undefined'
    ) {
      // A throttled refresh is not a failed one, but there is nothing this
      // call site can do with that distinction beyond NOT retrying: the
      // original 401 is returned and the session is left intact. The one
      // caller that must know is checkAuth, which would otherwise discard the
      // stored credentials — see auth.tsx.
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
      // Response is not JSON
      if (!response.ok) {
        return {
          data: null,
          error: {
            code: 'PARSE_ERROR',
            message: resolveErrorMessage({
              code: 'PARSE_ERROR',
              status: response.status,
              serverMessage: `Server returned non-JSON response with status ${response.status}`,
              locale: adminUiLocale(),
            }),
            status: response.status,
          },
        };
      }
      return { data: null, error: null };
    }

    if (!response.ok) {
      // Two envelopes exist: `{ error: { code, message, details } }` and the
      // legacy `{ error: 'string', code }`.
      const rawError: unknown = data.error;
      const errObj =
        rawError && typeof rawError === 'object'
          ? (rawError as { code?: string; message?: string; details?: Record<string, unknown> })
          : undefined;
      const errCode: string | undefined =
        errObj?.code ?? (data as unknown as { code?: string }).code;
      const errMessage = errObj?.message ?? (typeof rawError === 'string' ? rawError : undefined);
      // A super-admin who hasn't enrolled in 2FA gets 403 MFA_SETUP_REQUIRED on
      // every protected route. Send them straight to the enrollment page instead
      // of surfacing a dead "failed to load" error. The /account/security page
      // only calls non-gated routes (/auth/me, /auth/mfa/*) so this can't loop.
      // The session was revoked server-side (password change, signed out elsewhere): end it visibly, once.
      if (typeof window !== 'undefined' && errCode === 'TOKEN_REVOKED') handleSessionEnded();
      // A platform-admin token past the Ruling ID-15 limit (30 days since the sign-in): sign in again, then come back here.
      if (typeof window !== 'undefined' && errCode === 'REAUTH_REQUIRED')
        handleSessionEnded(undefined, 'reauth');
      // TEN-4: STEP_UP_REQUIRED is handled by apiRequest (confirm in place, retry once); it never ends the session here.
      if (
        typeof window !== 'undefined' &&
        (errCode === 'MFA_SETUP_REQUIRED' || errCode === 'MFA_ENROLLMENT_REQUIRED') && // staff: AUTH-PASSKEY-1
        window.location.pathname !== '/account/security'
      ) {
        // say why the page changed: the security page shows one sentence for this redirect, once
        try {
          window.sessionStorage.setItem(MFA_REDIRECT_NOTE_KEY, '1');
        } catch {
          /* storage blocked: the redirect still happens */
        }
        window.location.assign('/account/security');
      }
      let message = bilingualOrRaw(
        errMessage || `Request failed with status ${response.status}`,
        errObj?.details
      );
      // A plan-gated call must not hand a page the raw API text (audit G-2): pages render error.message as-is.
      if (
        isPlanGateError({ status: response.status, code: errCode }) &&
        (RAW_STATUS_MESSAGE.test(message) || RAW_PLAN_GATE_MESSAGES.includes(message))
      ) {
        message = PLAN_GATE_FALLBACK[adminUiLocale()];
      } else if (response.status === 403 && RAW_STATUS_MESSAGE.test(message)) {
        // A bare 403 is a permission denial (Ruling ADMIN-GATE-1), not a plan refusal: say so, never "upgrade".
        message = PERMISSION_DENIED_FALLBACK[adminUiLocale()];
      }
      if (options.quietUpsell) {
        // optional widget: no dialog
      } else if (response.status === 402) dispatchUpsell(errCode, message, errObj?.details);
      else if (response.status === 423 && errCode === 'STORE_NOT_OPERATIONAL') {
        // Ruling SUSPEND-OUT-1: a suspended store's send / payout is refused; the shell shows the suspension notice + appeal link.
        if (typeof window !== 'undefined')
          window.dispatchEvent(new CustomEvent(STORE_NOT_OPERATIONAL_EVENT));
      } else if (response.status === 403 && errCode === 'FEATURE_DISABLED') {
        // Only when the API says the PLAN withholds it (it names the unlocking sold plan).
        const flat = data as unknown as Record<string, unknown>;
        if (flat.upgradeTo) {
          const text = adminUiLocale() === 'ar' ? flat.messageAr : flat.messageEn;
          if (typeof text === 'string' && text) message = text;
          dispatchUpsell(errCode, message, {
            upgradeTo: flat.upgradeTo,
          });
        }
      }
      // ERROR_AR / ERROR_EN by code (UX:C-1): English server text never reaches the Arabic UI.
      // Plan-gate / permission fallbacks above are already localized, so they are left alone.
      if (message === (errMessage || `Request failed with status ${response.status}`)) {
        message = resolveErrorMessage({
          code: errCode,
          status: response.status,
          serverMessage: message,
          locale: adminUiLocale(),
          hasBilingualDetails: hasBilingualText(errObj?.details),
        });
      }
      // Pages hand `message` to <ErrorState>: a plan refusal renders as the upgrade card (lib/plan-gate-registry.ts).
      registerPlanGate(message, {
        status: response.status,
        code: errCode,
        details: (errObj?.details ?? (data as unknown as Record<string, unknown>)) as
          | Record<string, unknown>
          | undefined,
      });
      return {
        data: null,
        error: {
          code: errCode || 'SERVER_ERROR',
          message,
          status: response.status,
          details: errObj?.details,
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
        message: resolveErrorMessage({
          code: 'NETWORK_ERROR',
          status: 0,
          serverMessage: error instanceof Error ? error.message : 'Network request failed',
          locale: adminUiLocale(),
        }),
        status: 0,
      },
    };
  }
}

/**
 * Raw fetch with the same auth headers `apiRequest` adds, but returns
 * the unparsed Response so callers can stream HTML, blobs, or anything
 * non-JSON. Use this for invoice HTML, file downloads, and exports —
 * never for normal JSON endpoints (use `apiGet` etc. instead, which
 * also unwraps the API's `{ success, data, error }` envelope).
 *
 * The reason this exists at all: iOS Safari/WebKit purges third-party
 * cookies aggressively, so the iOS admin PWA depends on the Bearer
 * token in localStorage. A bare `fetch(url, { credentials: 'include' })`
 * misses the Bearer header and gets 401 on every authenticated request.
 */
export async function apiFetch(endpoint: string, options: RequestInit = {}): Promise<Response> {
  const url = endpoint.startsWith('http') ? endpoint : `${getApiUrl()}${endpoint}`;
  const method = (options.method || 'GET').toUpperCase();

  // Rebuilt for the retry so a refreshed Bearer/CSRF token is picked up.
  const requests = requestsOfThisPage();
  const buildHeaders = (): Record<string, string> => {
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

    // STORE-QA-56: a multipart body is not `application/json`, so the API's
    // CSRF gate (apps/api/src/middleware/security.ts, "custom request header"
    // branch) only lets a cookie-only session through when this header is set.
    // The admin never sends X-Session-ID, so without it every FormData write
    // (InstaPay receipt, imports, uploads) 403s CSRF_MISSING_SESSION whenever
    // there is no Bearer token in localStorage.
    const writeHeaders: Record<string, string> = {};
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
      writeHeaders['X-Requested-With'] = 'XMLHttpRequest';
    }

    return {
      ...writeHeaders,
      ...authHeaders,
      ...csrfHeaders,
      ...(options.headers as Record<string, string>),
    };
  };

  let response = await requests.send(url, {
    ...options,
    credentials: 'include',
    headers: buildHeaders(),
  });

  // Same transparent refresh-on-401 as apiRequest — keeps file downloads /
  // invoice HTML working after the short-lived access token expires.
  if (
    response.status === 401 &&
    requests.mayAct() &&
    !endpoint.startsWith('/auth/') &&
    typeof window !== 'undefined'
  ) {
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

  return response;
}

/**
 * GET request helper
 */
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

/** GET for an optional widget: a plan refusal (402/403) never opens the upgrade dialog. */
export async function apiGetQuiet<T = unknown>(endpoint: string) {
  return apiRequest<T>(endpoint, { method: 'GET', quietUpsell: true });
}

/** The `meta` block list routes return beside `data` (see expenses.routes.ts). */
export interface PageMeta {
  page: number;
  perPage: number;
  total: number;
  totalPages: number;
}

/**
 * GET a list route that answers `{ data: items, meta }` and KEEP `meta`.
 * `apiGet` unwraps one layer and drops the sibling `meta`, so a page built on it
 * can show 50 rows with no way to know a 51st exists (issue 2417) — use this
 * wherever the total or page count is shown. Same auth/refresh path as
 * `apiGet` (it rides on `apiFetch`); `meta` is null when the route sent none.
 */
export async function apiGetPage<T = unknown>(
  endpoint: string
): Promise<{ data: T[] | null; meta: PageMeta | null; error: ApiError | null }> {
  try {
    const response = await apiFetch(endpoint, { method: 'GET' });
    let body: {
      data?: T[];
      meta?: PageMeta;
      error?: { code?: string; message?: string; details?: Record<string, unknown> };
    } | null = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    if (!response.ok || !body) {
      return {
        data: null,
        meta: null,
        error: {
          code: body?.error?.code || 'SERVER_ERROR',
          message: resolveErrorMessage({
            code: body?.error?.code,
            status: response.status,
            serverMessage: bilingualOrRaw(
              body?.error?.message || `Request failed with status ${response.status}`,
              body?.error?.details
            ),
            locale: adminUiLocale(),
            hasBilingualDetails: hasBilingualText(body?.error?.details),
          }),
          status: response.status,
          details: body?.error?.details,
        },
      };
    }
    return {
      data: Array.isArray(body.data) ? body.data : [],
      meta: body.meta ?? null,
      error: null,
    };
  } catch (error) {
    return {
      data: null,
      meta: null,
      error: {
        code: 'NETWORK_ERROR',
        message: resolveErrorMessage({
          code: 'NETWORK_ERROR',
          status: 0,
          serverMessage: error instanceof Error ? error.message : 'Network request failed',
          locale: adminUiLocale(),
        }),
        status: 0,
      },
    };
  }
}

/**
 * POST request helper
 */
export async function apiPost<T = unknown>(endpoint: string, body?: unknown) {
  return apiRequest<T>(endpoint, {
    method: 'POST',
    body: body ? JSON.stringify(body) : undefined,
  });
}

/**
 * PUT request helper
 */
export async function apiPut<T = unknown>(endpoint: string, body?: unknown) {
  return apiRequest<T>(endpoint, {
    method: 'PUT',
    body: body ? JSON.stringify(body) : undefined,
  });
}

/**
 * DELETE request helper
 */
export async function apiDelete<T = unknown>(endpoint: string) {
  return apiRequest<T>(endpoint, { method: 'DELETE' });
}

/**
 * PATCH request helper
 */
export async function apiPatch<T = unknown>(endpoint: string, body?: unknown) {
  return apiRequest<T>(endpoint, {
    method: 'PATCH',
    body: body ? JSON.stringify(body) : undefined,
  });
}

/**
 * The API answers a plan-limit stop with 402 PLAN_LIMIT_REACHED and the text in
 * both languages (`details.messageEn` / `details.messageAr`). Every admin page
 * shows `error.message` as-is, so pick the Arabic text here, once, when the UI
 * is RTL — platform-level, no per-page handling.
 */
/**
 * The admin UI language for error text, read where the UI itself declares it (`<html dir>`).
 * The one source every error reader uses (`localizedApiMessage`, the upload readers, the 3D
 * card's own validation messages) so a toast can never be in a different language from its
 * neighbour. Call it in handlers, not during render (render-time document reads are banned).
 */
export function adminUiLocale(): 'ar' | 'en' {
  return typeof document !== 'undefined' && document.documentElement.dir === 'rtl' ? 'ar' : 'en';
}

/**
 * Per-field messages from a VALIDATION_ERROR's `details` (`{ field: string[] }`, plus the bilingual sentence keys
 * which are skipped), so a form can show the error under the field instead of one generic line.
 */
const FIELD_INVALID_AR = 'القيمة دي مش مظبوطة. راجعها وجرّب تاني.';

export function fieldErrorsFrom(
  details: Record<string, unknown> | undefined
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!details) return out;
  const fields = Object.entries(details).filter(
    ([k, v]) => k !== 'messageAr' && k !== 'messageEn' && Array.isArray(v)
  );
  // A single-field refusal that carries its own bilingual sentence (e.g. a wrong role) shows that sentence.
  const bilingual = bilingualOrRaw('', details);
  for (const [field, value] of fields) {
    const first = (value as unknown[]).find((v): v is string => typeof v === 'string');
    // zod issue text is English only: in the Arabic UI a field without its own bilingual sentence gets a fixed Arabic one.
    const own = fields.length === 1 && bilingual ? bilingual : null;
    if (first) out[field] = own ?? (adminUiLocale() === 'ar' ? FIELD_INVALID_AR : first);
  }
  return out;
}

function bilingualOrRaw(message: string, details: Record<string, unknown> | undefined): string {
  // Any code whose details carry both-language text is localized (plan limits,
  // subscription gates, go-live gates, ...). apiRequest applies its own gates + the map after this.
  const link = linkRefusal(details, adminUiLocale());
  if (link) return link;
  const text = adminUiLocale() === 'ar' ? details?.messageAr : details?.messageEn;
  return typeof text === 'string' && text ? text : message;
}

/**
 * The sentence a page shows for an API refusal it read itself (an XHR upload, a raw fetch): the server's
 * `details.messageAr/messageEn` when it sent them, else the fixed ERROR_AR / ERROR_EN sentence for the code or the
 * status (`resolveErrorMessage`). Never the raw English server text in the Arabic UI, never a 5xx's text in either
 * (2026-11-10: the onboarding photo upload printed "Internal server error" on the Arabic page, Ruling ADMIN-ERR-1).
 */
export function localizedApiMessage(
  code: string | undefined,
  message: string,
  details: Record<string, unknown> | undefined,
  status?: number
): string {
  const text = bilingualOrRaw(message, details);
  return resolveErrorMessage({
    code,
    status,
    serverMessage: text,
    locale: adminUiLocale(),
    hasBilingualDetails: hasBilingualText(details),
  });
}

/** True when the API sent the text in the admin's language itself (`details.messageAr` / `messageEn`). */
function hasBilingualText(details: Record<string, unknown> | undefined): boolean {
  const text = adminUiLocale() === 'ar' ? details?.messageAr : details?.messageEn;
  return typeof text === 'string' && text.length > 0;
}

/** Fired on a 423 STORE_NOT_OPERATIONAL; `StoreNotOperationalNotice` (mounted in the shell) answers it. */
export const STORE_NOT_OPERATIONAL_EVENT = 'ebda:store-not-operational';

export interface UpsellEventDetail {
  code: string;
  message: string;
  upgradeTo: { code: string; nameEn: string; nameAr: string } | string | null;
  limitKey: string | null;
}

/** Tell the shell a 402 happened so it can offer an upgrade (UpsellDialog). */
function dispatchUpsell(
  code: string | undefined,
  message: string,
  details: Record<string, unknown> | undefined
): void {
  if (typeof window === 'undefined') return;
  const upgradeTo = details?.upgradeTo as UpsellEventDetail['upgradeTo'] | undefined;
  window.dispatchEvent(
    new CustomEvent<UpsellEventDetail>('ebda:upsell', {
      detail: {
        code: code ?? 'SERVER_ERROR',
        message,
        upgradeTo: upgradeTo ?? null,
        limitKey: typeof details?.limitKey === 'string' ? details.limitKey : null,
      },
    })
  );
}
