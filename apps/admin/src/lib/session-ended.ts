/**
 * P0 logout audit (2026-11-03): a revoked session (password changed, signed out on another device) used to end as a
 * burst of failing calls and a silent logout. Now it ends once, with a calm message on /login and the page the person
 * was on as a same-origin `returnTo`.
 */
import { PUBLIC_PATHS } from './public-paths';

export const SESSION_ENDED_KEY = 'ebda.sessionEnded';

/**
 * Why the session ended. `revoked`: password changed or signed out elsewhere (the original P0 message). `reauth`: a platform
 * administrator's sign-in is older than the Ruling ID-15 limit (30 days), so the identity service or the API answered 401
 * REAUTH_REQUIRED; the session still exists, but only a fresh sign-in with the second factor brings the admin power back.
 */
export type SessionEndReason = 'revoked' | 'reauth';

/** The `ended=` value on /login for each reason (`1` stays the revoked one, links already in the wild keep working). */
const ENDED_QUERY: Record<SessionEndReason, string> = { revoked: '1', reauth: 'reauth' };

/** Same-origin absolute path only: no scheme, no `//host`, no backslash, no control characters, not the login page. */
function safeReturnPath(raw: string | null | undefined): string | null {
  if (!raw || raw.length > 2048) return null;
  if (!raw.startsWith('/') || raw.startsWith('//')) return null;
  if (/[\\\u0000-\u001f\u007f]/.test(raw)) return null;
  const path = raw.split(/[?#]/)[0].replace(/\/+$/, '') || '/';
  if (PUBLIC_PATHS.includes(path)) return null;
  return raw;
}

export function buildSessionEndedUrl(
  returnPath: string | null | undefined,
  reason: SessionEndReason = 'revoked'
): string {
  const safe = safeReturnPath(returnPath);
  const ended = `ended=${ENDED_QUERY[reason]}`;
  return safe ? `/login?returnTo=${encodeURIComponent(safe)}&${ended}` : `/login?${ended}`;
}

let redirecting = false;

export interface EndedLocation {
  pathname: string;
  search: string;
  assign: (url: string) => void;
}

/**
 * End the session visibly. Idempotent; a no-op on public pages, where nobody was signed in. Pass `undefined` as the location
 * to use the current page (`handleSessionEnded(undefined, 'reauth')`).
 */
export function handleSessionEnded(
  loc: EndedLocation | undefined = typeof window === 'undefined'
    ? undefined
    : {
        pathname: window.location.pathname,
        search: window.location.search,
        assign: u => window.location.assign(u),
      },
  reason: SessionEndReason = 'revoked'
): void {
  if (!loc || redirecting) return;
  const path = loc.pathname.replace(/\/+$/, '') || '/';
  if (PUBLIC_PATHS.includes(path)) return;
  redirecting = true;
  try {
    window.sessionStorage.setItem(SESSION_ENDED_KEY, reason === 'reauth' ? 'reauth' : '1');
  } catch {
    // storage blocked: the ?ended= query still carries the message
  }
  loc.assign(buildSessionEndedUrl(`${loc.pathname}${loc.search}`, reason));
}

/**
 * Read-once: why the last session ended, for the login page's note. The stored flag wins over the query, so a second redirect
 * racing this one (the AuthProvider's plain `?ended=1`) cannot turn a re-authentication note into the "revoked" one.
 */
export function consumeSessionEndReason(search = ''): SessionEndReason | null {
  let flag: string | null = null;
  try {
    flag = window.sessionStorage.getItem(SESSION_ENDED_KEY);
    window.sessionStorage.removeItem(SESSION_ENDED_KEY);
  } catch {
    // storage blocked: the query alone says it
  }
  if (flag === 'reauth') return 'reauth';
  if (flag === '1') return 'revoked';
  const q = new URLSearchParams(search).get('ended');
  if (q === 'reauth') return 'reauth';
  if (q === '1') return 'revoked';
  return null;
}
