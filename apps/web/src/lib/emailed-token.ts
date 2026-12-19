/**
 * The shopper's emailed one-time links (`/auth/verify-email`, `/auth/reset-password`): read the token ONCE, take it out of the
 * address bar, and keep it in memory for the rest of this visit.
 *
 * The link carries the token in the #fragment (`#token=…`): a fragment is never sent to a server, written to an access log or
 * put in a Referer header. A link mailed before that change has `?token=…`; it keeps working until it expires, and the query
 * token is dropped from the address bar at once, exactly like the fragment one.
 *
 * Why in memory and not read again from the URL: the bar is clean after the first read, yet "Try again" after a throttled
 * answer, a React strict-mode second effect, a remount and the storefront language switch all need the SAME token. It is never
 * written to storage or a cookie.
 *
 * One slot: the capture is bound to its page (the `/ar` or `/en` prefix is ignored, so a language switch keeps it) and to the
 * history entry it was read on (`history.length`): a remount reuses it, a new visit (a navigation pushes an entry) does not.
 */
import { replaceAddressBar } from '@ebda/shared';

interface Captured {
  page: string;
  token: string;
  entry: number;
}

let captured: Captured | null = null;

/**
 * The page already ANSWERED for its token (verified, reset done, or the link was refused). The token is gone, but the page now
 * shows that answer from its own state, so a language switch must still change it in place: a navigation would load a new page
 * with no token and replace "Email Verified!" with "Invalid Link".
 */
let settled: { page: string; entry: number } | null = null;

/** The storefront pages a one-time sign-in link opens. */
const EMAILED_PAGES = new Set(['/auth/verify-email', '/auth/reset-password']);

/** `/ar/auth/verify-email` and `/en/auth/verify-email` are the same page. */
const pageKey = (pathname: string): string => pathname.replace(/^\/(?:ar|en)(?=\/|$)/, '') || '/';

/** The token in the address bar: the fragment first, else a `?token=` from a link mailed before the move. */
function tokenInAddressBar(): string | null {
  const fromHash = new URLSearchParams(window.location.hash.replace(/^#/, '')).get('token');
  const fromQuery = new URLSearchParams(window.location.search).get('token');
  return fromHash || fromQuery || null;
}

export function takeEmailedToken(): string | null {
  const page = pageKey(window.location.pathname);
  const found = tokenInAddressBar();
  if (found) {
    // An explicit verification link starts a new result, even if navigation reused the history entry.
    if (page === '/auth/verify-email' && verifiedOnThisPage()) {
      const state = { ...window.history.state, [VERIFIED_STATE_KEY]: false };
      window.history.replaceState(state, '');
    }
    captured = { page, token: found, entry: window.history.length };
    settled = null;
    // Drop the token from the bar now (keeping any other query parameter), before anything records the URL.
    const url = new URL(window.location.href);
    url.searchParams.delete('token');
    url.hash = '';
    replaceAddressBar(`${url.pathname}${url.search}`, window.location.search);
  } else if (captured && (captured.page !== page || captured.entry !== window.history.length)) {
    captured = null;
  }
  if (settled && (settled.page !== page || settled.entry !== window.history.length)) settled = null;
  return captured?.token ?? null;
}

/**
 * True while an emailed token is live on THIS page: captured in memory, or still in the address bar waiting to be read. Anything
 * that would reload or navigate away (the language switch) must check this first, because the token may not go back into the
 * URL, storage or a cookie.
 */
export function hasEmailedToken(): boolean {
  const page = pageKey(window.location.pathname);
  if (captured && captured.page === page) return true;
  // a refresh of a page that already verified: the module state is gone, the history entry still says "verified"
  if (EMAILED_PAGES.has(page) && verifiedOnThisPage()) return true;
  if (settled && settled.page === page && settled.entry === window.history.length) return true;
  // only the emailed sign-in pages: a `?token=` on any other page (an unsubscribe or review link) is not ours to protect
  return EMAILED_PAGES.has(page) && tokenInAddressBar() !== null;
}

/**
 * After a success or a refused link: the token is never reused this visit. The page keeps its answer on screen, so the
 * language switch still changes it in place (`hasEmailedToken` stays true for this page and history entry).
 */
export function forgetEmailedToken(): void {
  if (captured) settled = { page: captured.page, entry: captured.entry };
  captured = null;
}

/** Forget everything, including the answered-page marker. */
// pq-allow(unused-export): test seam, imported by the emailed-token tests
export function resetEmailedTokenState(): void {
  captured = null;
  settled = null;
}

// "Already verified" lives in the history entry's state: it survives a refresh of this very page, it is not a cookie or a
// storage write (so nothing to list in the cookie notice), and a new visit (a new entry) never inherits it.
const VERIFIED_STATE_KEY = 'ebdaEmailVerified';

/** True when this history entry already shows a successful verification. */
export function verifiedOnThisPage(): boolean {
  const state = window.history.state as Record<string, unknown> | null;
  return state?.[VERIFIED_STATE_KEY] === true;
}

/** Remember, in this history entry, that the verification succeeded (no URL change, so the router needs no update). */
export function markVerifiedOnThisPage(): void {
  const state = (window.history.state ?? {}) as Record<string, unknown>;
  window.history.replaceState({ ...state, [VERIFIED_STATE_KEY]: true }, '');
}

/** The language switch's swap of the address (see `replaceAddressBar`); the verified marker stays. */
export function replaceAddressInPlace(url: string): void {
  replaceAddressBar(url);
}
