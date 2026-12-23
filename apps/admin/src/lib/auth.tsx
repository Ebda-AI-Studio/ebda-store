'use client';

import { createContext, useContext, useEffect, useCallback, useRef, ReactNode } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import {
  getApiUrl,
  refreshSession,
  checkSession,
  checkSessionWithMountRetries,
  hasSessionEvidence,
  setSessionDoubtListener,
  bumpSessionGeneration,
  clearPendingLogout,
  performLogout,
  readStoredRefreshToken,
  markSessionEvidence,
  clearStoredSession,
  rememberGrant,
  dropPageSession,
  forgetPerson,
} from './api';
import {
  isIosWebkit,
  safeInternalPath,
  sessionHintCookieClears,
  sessionHintCookieSet,
} from '@ebda/shared';
import {
  forgetRefusals,
  pageMayAct,
  recordAccount,
  SessionBusyError,
  takeSessionTurn,
  tokenSubject,
  useSessionCheck,
  type ConnectionLineState,
} from '@ebda/ui/session-watch';
import { useT } from '@/i18n/useT';
import { FOCUS_MODE_STORAGE_KEY } from '@/lib/focus-mode-key';
import { passkeyAssertion, type PasskeyMode } from './passkeys';
import { SignInError, signInMessageKey } from './sign-in-error';
import { safeSignInReturn } from './sign-in-return';
import { PUBLIC_PATHS } from './public-paths';
import { buildSessionEndedUrl } from './session-ended';
import { confirmLeaveIfDirty } from '@/hooks/unsaved-navigation';
import {
  AccountsError,
  accountsLogin,
  accountsLoginMfa,
  accountsLoginCodeRequest,
  accountsLoginCodeVerify,
  accountsLogout,
  establishApiSession,
  type LoginResult,
} from './accounts';

interface User {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  role: 'super_admin' | 'store_admin' | 'staff' | 'customer';
  /** This session holds the platform admin's second-step grant (the API says so; `role` is the profile's). Routing only. */
  platformAdmin?: boolean;
}

export interface MfaChallenge {
  mfaRequired: true;
  challengeToken: string;
}

interface AuthContextType {
  user: User | null;
  /** True until the server gave a clear answer about the session; "no answer" is never reported as signed out. */
  isLoading: boolean;
  isAuthenticated: boolean;
  /** "No connection, we are trying again": whether to show it, and the button. */
  connection: ConnectionLineState;
  login: (email: string, password: string) => Promise<void | MfaChallenge>;
  completeMfaLogin: (challengeToken: string, code: string) => Promise<void>;
  /** Ask for an e-mailed sign-in code (merchant owners). Always resolves the same way for any address. */
  requestLoginCode: (email: string) => Promise<void>;
  /** Sign in with the e-mailed code: navigates on success, or returns the MFA challenge for an authenticator holder. */
  loginWithCode: (email: string, code: string) => Promise<void | MfaChallenge>;
  /** Sign in with a passkey. A passkey satisfies MFA (Ruling PASSKEY-4): no code step follows. */
  loginWithPasskey: (mode: PasskeyMode) => Promise<void>;
  /** `force`: a sign-out that must happen (security change, closed account), so unsaved changes are not asked about. */
  logout: (opts?: { force?: boolean }) => Promise<void>;
  refreshToken: () => Promise<boolean>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

const API_URL = `${getApiUrl()}/api/v1`;

/**
 * Post-login destination: honor a validated internal ?returnTo= (set by the
 * session-kick redirect below) so a re-authenticating user lands back where
 * they were. `safeInternalPath` rejects offsite targets (absolute,
 * protocol-relative `//host`, AND backslash tricks `/\host` that a naive
 * `startsWith('//')` guard misses); we additionally reject the /login page
 * itself to avoid a redirect loop.
 *
 * A plain module-level function (no hooks) so the login page can also call it
 * — needed once that page redirects away on an already/newly-authenticated
 * session (see #1814: the mount check now runs on /login too, and this is
 * where a recovered session sends the user).
 */
export function postLoginDestination(): string {
  if (typeof window === 'undefined') return '/';
  // Another Ebda product (Chat) sent the person here with ?return=<url>: honored ONLY for an https URL on the explicit
  // host allowlist (Ruling SIGNIN-RETURN-1); the result is an absolute URL, which `goAfterSignIn` navigates to.
  const external = safeSignInReturn(new URLSearchParams(window.location.search).get('return'));
  if (external) return external;
  const raw = new URLSearchParams(window.location.search).get('returnTo');
  const dest = safeInternalPath(raw, '/');
  if (dest === '/login' || dest.startsWith('/login/') || dest.startsWith('/login?')) {
    return '/';
  }
  return dest;
}

/** Go where `postLoginDestination()` said: an absolute https URL leaves the app, anything else is an in-app route. */
export function goAfterSignIn(
  router: { push: (href: string) => void; replace: (href: string) => void },
  dest: string,
  how: 'push' | 'replace' = 'push'
): void {
  if (/^https:\/\//i.test(dest)) window.location.assign(dest);
  else router[how](dest);
}

export { PUBLIC_PATHS } from './public-paths';

/** Dev-only visual previews (no session needed). Empty in production builds. */
export const DEV_PREVIEW_PATHS: readonly string[] =
  process.env.NODE_ENV === 'development' ? ['/dev-preview/order-alerts'] : [];

export function isPublicPath(pathname: string | null | undefined): boolean {
  const p = pathname ? pathname.replace(/\/+$/, '') || '/' : '';
  return !!p && (PUBLIC_PATHS.includes(p) || DEV_PREVIEW_PATHS.includes(p));
}

const checkSessionOnce = (options: { isCurrent: () => boolean; mayRenew: boolean }) =>
  checkSession(API_URL, { ...options, once: true });

export function AuthProvider({ children }: { children: ReactNode }) {
  const t = useT('auth.login');
  const router = useRouter();
  const pathname = usePathname();
  // On /login a browser that had a session keeps asking too, so a signed-in person who landed there is taken back by the login
  // page's own redirect as soon as a check succeeds, without a reload. Those retries only read; they never renew a session.
  const {
    user,
    setUser,
    isWaiting: isLoading,
    runCheck,
    leaveEarlierSession,
    endedRef,
    line,
  } = useSessionCheck<User>({
    checkOnce: checkSessionOnce,
    isPublic: isPublicPath(pathname),
    hasEvidence: hasSessionEvidence,
    onDoubt: setSessionDoubtListener,
    onOtherAccount: dropPageSession,
    forgetPerson,
  });
  // Track whether the initial auth check has run so we only hit /auth/me
  // once on mount — not on every pathname change. Subsequent navigations
  // trust the in-memory user state; the 401-refresh path in api.ts handles
  // keeping the access token alive for individual requests.
  const authCheckedRef = useRef(false);

  // Delegate to the SAME single-flight refreshAccessToken() used by
  // apiRequest() in api.ts so concurrent callers (checkAuth on mount +
  // a 401-retry from an in-flight API request) share ONE /auth/refresh
  // rotation instead of racing and tripping server-side reuse-detection.
  // The module-level refreshInFlight in api.ts IS the single-flight guard —
  // no separate ref is needed here.
  const refreshToken = useCallback(async (): Promise<boolean> => {
    // On iOS/iPadOS the refresh token lives in localStorage (the httpOnly
    // cookie is unreliable for installed PWAs); elsewhere it rides in the
    // refresh_token httpOnly cookie. /auth/refresh accepts either, and is
    // called even when iOS has no stored token: a browser holding dead session
    // cookies gets them cleared by that request and by nothing else (#1531).
    // The context's own contract stays boolean — only 'refreshed' is a
    // success. checkAuth needs the third outcome and calls refreshSession()
    // directly.
    return (await refreshSession()) === 'refreshed';
  }, []);

  // checkSessionWithMountRetries (api.ts) waits out a short throttle itself
  // (#1782). What is still unknown after that - no connection, a time-out, 429,
  // 5xx - stays "loading" and useSessionCheck asks again with growing pauses:
  // only a clear answer signs anyone out or opens /login (#2096, #2161).
  const checkAuth = useCallback(
    () => runCheck(({ isCurrent }) => checkSessionWithMountRetries(API_URL, { isCurrent })),
    [runCheck]
  );

  // Request persistent storage so iOS ITP doesn't evict localStorage (and the
  // refresh token) after ~7 days of inactivity. Best-effort: no-ops on
  // unsupported browsers, never throws.
  useEffect(() => {
    if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
      navigator.storage.persist().catch(() => {});
    }
  }, []);

  // Check auth ONCE on mount, on EVERY route including /login. We
  // deliberately do NOT include `pathname` in the dependency array:
  // re-running /auth/me on every navigation is wasteful and, worse, creates
  // a race where the checkAuth refresh and the api.ts 401-retry refresh fire
  // concurrently, rotate the same token twice, and trip reuse-detection →
  // instant logout. In-memory `user` state already reflects the session;
  // individual API calls handle their own 401→refresh→retry via api.ts.
  //
  // This used to skip the check entirely when the mount pathname was
  // /login ("no session to check"), which was the actual bug in #1814: a
  // throttled checkAuth on a PROTECTED route leaves the refresh token intact
  // and routes here, and the documented recovery — "a reload signs you back
  // in without a password" — never ran, because reloading /login is exactly
  // the mount this skip suppressed. On a genuinely-anonymous /login visit the
  // check costs ONE /auth/me: with no session evidence in this browser it
  // never posts /auth/refresh and never enters the throttle ladder (#2163 —
  // it used to, feeding the shared anon refresh bucket up to 8× per load). On
  // a real surviving session it lets the login page redirect the user
  // straight into the app instead of showing them a password form.
  useEffect(() => {
    if (authCheckedRef.current) return;
    authCheckedRef.current = true;
    checkAuth();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Redirect if not authenticated. Carry the current location as ?returnTo=
  // so re-authenticating lands the user back on the page (and query) they
  // were kicked from, not the dashboard. Intentional logout() pushes a bare
  // /login — only the unauthenticated kick preserves location.
  useEffect(() => {
    if (!isLoading && !user && !isPublicPath(pathname)) {
      const here =
        typeof window !== 'undefined'
          ? `${window.location.pathname}${window.location.search}`
          : pathname;
      // A session that ended while this page was open says so on /login, as everywhere else.
      if (endedRef.current === 'again') {
        router.push('/login?ended=again');
        return;
      }
      if (endedRef.current) {
        router.push(buildSessionEndedUrl(here));
        return;
      }
      const returnTo = here && here !== '/' ? `?returnTo=${encodeURIComponent(here)}` : '';
      router.push(`/login${returnTo}`);
    }
  }, [isLoading, user, pathname, router, endedRef]);

  /** Shared token-storage logic used by both normal login and MFA completion. */
  function storeSession(data: { user: User; csrfToken?: string }) {
    // A fresh session: any check still in flight is about the old one and
    // must not clear these tokens when it lands (#2161). An explicit login is
    // also what lifts a pending (unconfirmed) logout.
    bumpSessionGeneration();
    clearPendingLogout();
    // The anonymous-mount gate's evidence that a session exists here (#2163).
    markSessionEvidence();
    // No token is persisted in JS: the session is the identity service's HttpOnly cookie plus the Store API's own.
    // The CSRF token is stored on EVERY platform, not just iOS: it is a
    // double-submit token, meant to be JS-readable, and a session without it
    // cannot make a state-changing request. Admin and orders are safe today
    // only because they sit on PLATFORM origins, which remain CSRF-exempt —
    // this is the same latent defect that broke storefront writes on merchant
    // custom domains, fixed here so the copies cannot diverge again.
    if (data.csrfToken) {
      localStorage.setItem('csrfToken', data.csrfToken);
    }
    // Set session indicator cookie so middleware can gate admin pages. 30
    // days is the "looks signed in" hint window — the real session lasts as
    // long as the refresh token (the access token is short-lived and silently
    // rotates), so this is just a UX hint, not the auth source of truth.
    document.cookie = sessionHintCookieSet(30 * 24 * 60 * 60);
    setUser(data.user);
  }

  /** The service accepted a sign-in step: a check about the earlier session may not decide any more. */
  function signInAccepted() {
    dropPageSession();
    leaveEarlierSession();
    setUser(null);
  }

  /**
   * Every way of signing in ends here. `identify` is the request that makes the identity session; it and the exchange for the
   * Store session are one turn, so nothing of the person before can be written between them or after them.
   */
  async function signIn(
    identify: (signal: AbortSignal) => Promise<LoginResult>
  ): Promise<void | MfaChallenge> {
    const { result, user } = await takeSessionTurn('sign-in', async signal => {
      const result = await identify(signal);
      if (result.mfaRequired || result.secondFactorRequired) return { result, user: null };
      signInAccepted();
      clearPendingLogout();
      recordAccount(tokenSubject(result.access_token), true);
      const user = await establishApiSession<User>(result.access_token, signal).catch(e => {
        throw e instanceof AccountsError ? e : new Error(t('loginFailed'));
      });
      forgetRefusals();
      return { result, user };
    }).catch(e => {
      if (e instanceof SessionBusyError) throw new SignInError(t('signInBusy'), 'signInBusy');
      throw e;
    });
    // MFA challenge: surface it to the login page so it can show the code-entry step.
    if (result.mfaRequired) {
      signInAccepted();
      return { mfaRequired: true, challengeToken: result.challenge };
    }
    // A platform admin who has a passkey cannot sign in with the password alone: the server made no session; say so.
    if (result.secondFactorRequired || !user) throw new Error(t('adminNeedsSecondFactor'));
    const accessToken = result.access_token;
    // Check if user is admin or staff BEFORE anything is armed: a refused customer must not keep a live refresh timer.
    const adminRoles = ['super_admin', 'store_admin', 'staff'];
    if (!adminRoles.includes(user.role)) {
      // End both sessions the sign-in just created (best effort); the accessDenied message still reaches the page.
      clearStoredSession();
      await Promise.allSettled([performLogout(API_URL, null), accountsLogout(accessToken)]);
      throw new Error(t('accessDenied'));
    }
    rememberGrant({ access_token: accessToken });
    storeSession({ user });
    // A platform admin without a second factor has no admin power yet (Ruling ID-15): send them to enrol one.
    // A platform admin who must enrol a second factor does that first; the Chat return is not honoured over it.
    goAfterSignIn(
      router,
      result.mfaEnrollmentRequired === true ? '/account/security' : postLoginDestination()
    );
  }

  /** Map an identity-service refusal to the page's existing messages. */
  function signInError(e: unknown, fallback: string): Error {
    if (e instanceof AccountsError) {
      // Our own sentence for every refusal; the service's raw English never reaches the page (audit A-1).
      const key = signInMessageKey(e.status, e.code);
      return new SignInError(t(key), key);
    }
    // A network failure ('Failed to fetch') is not a sentence for a merchant either.
    return new Error(fallback);
  }

  /** The refusal of the identity service in our words. */
  const inOurWords =
    <T,>(request: (signal: AbortSignal) => Promise<T>, fallback: string) =>
    (signal: AbortSignal): Promise<T> =>
      request(signal).catch(e => {
        throw signInError(e, fallback);
      });

  const login = (email: string, password: string) =>
    signIn(inOurWords(signal => accountsLogin(email, password, signal), t('loginFailed')));

  async function requestLoginCode(email: string): Promise<void> {
    try {
      await accountsLoginCodeRequest(email);
    } catch (e) {
      throw signInError(e, t('loginFailed'));
    }
  }

  const loginWithCode = (email: string, code: string) =>
    signIn(
      inOurWords(signal => accountsLoginCodeVerify(email, code, signal), t('mfaVerifyFailed'))
    );

  async function completeMfaLogin(challengeToken: string, code: string): Promise<void> {
    await signIn(
      inOurWords(signal => accountsLoginMfa(challengeToken, code, signal), t('mfaVerifyFailed'))
    );
  }

  async function loginWithPasskey(mode: PasskeyMode): Promise<void> {
    await passkeyAssertion(mode, signIn);
  }

  async function logout(opts?: { force?: boolean }) {
    // Another account signed in meanwhile: this page closes, the other session is not ours to end.
    if (!pageMayAct()) return;
    // A dirty form on screen asks first; nothing is cleared or revoked if the user stays. A forced sign-out never asks.
    if (opts?.force !== true && !(await confirmLeaveIfDirty())) return;
    // No check that is still running, and no retry, may bring the session back.
    leaveEarlierSession();
    // iOS-gated like every other refresh-token read (#1945): elsewhere the
    // token rides the httpOnly cookie, which the server revokes when the body
    // carries none — a leftover localStorage value would be revoked instead.
    // readStoredRefreshToken also REMOVES a non-iOS residue copy (#2034).
    const refreshTokenValue =
      typeof window !== 'undefined' ? readStoredRefreshToken(isIosWebkit()) : null;

    // Invalidate the refresh token server-side before clearing local state.
    // The API also clears the HTTP-only auth cookie in its response.
    // Authoritative, not best-effort (#2160): performLogout bumps the session
    // generation so no in-flight check can restore the session, and records
    // the logout as pending until the server confirms it. While it is pending
    // every session check (a reload of /login included) re-sends it instead of
    // reading /auth/me, so a logout that never reached the API cannot be
    // undone by the cookies it failed to clear.
    await performLogout(API_URL, refreshTokenValue);

    // accessToken + refreshToken + the session-evidence marker (#2163).
    clearStoredSession();
    localStorage.removeItem('csrfToken');
    // A second admin signing into this device otherwise inherited whichever
    // store the previous admin last focused — FocusModeContext restores it
    // from localStorage on mount with no per-user validation.
    localStorage.removeItem(FOCUS_MODE_STORAGE_KEY);
    // Clear session indicator cookie
    for (const c of sessionHintCookieClears()) document.cookie = c;
    setUser(null);
    router.push('/login');
  }

  return (
    <AuthContext.Provider
      value={{
        user,
        isLoading,
        isAuthenticated: !!user,
        connection: line,
        login,
        completeMfaLogin,
        requestLoginCode,
        loginWithCode,
        loginWithPasskey,
        logout,
        refreshToken,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
