/**
 * Which account this page belongs to, and which account signed in last in this browser. The session cookies are shared by every
 * tab: a page whose account is no longer the signed-in one sends nothing more and closes.
 *
 * Nothing here is trusted as a proof of identity: the API verifies every request. It only compares accounts.
 */

function tokenClaims(token: string | null | undefined): Record<string, unknown> | null {
  try {
    const part = token?.split('.')[1];
    if (!part) return null;
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/');
    const json = atob(b64.padEnd(b64.length + ((4 - (b64.length % 4)) % 4), '='));
    const claims = JSON.parse(json) as unknown;
    return claims && typeof claims === 'object' ? (claims as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The `sub` claim of an identity token: the user id `/auth/me` answers with. */
export function tokenSubject(token: string | null | undefined): string | null {
  const sub = tokenClaims(token)?.sub;
  return typeof sub === 'string' ? sub : null;
}

/** True when the Bearer this browser sends is a support "view as" token (it carries `impersonatedBy`). */
export function isImpersonationSession(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return !!tokenClaims(localStorage.getItem('accessToken'))?.impersonatedBy;
  } catch {
    return false;
  }
}

/** `<account id> <mark>`: the mark is new for every sign-in. An opaque id, no credential. */
const ACCOUNT_KEY = 'ebda.account';

let pageAccount: string | null = null;
let closePage: (() => void) | null = null;
let forgetPerson: (() => void) | null = null;

export function accountMark(): string | null {
  try {
    return typeof window === 'undefined' ? null : localStorage.getItem(ACCOUNT_KEY);
  } catch {
    return null;
  }
}

const lastAccount = () => accountMark()?.split(' ')[0] || null;

/** The account the server confirmed for this page. A "view as" page has two on purpose and is not compared. */
export function setPageAccount(id: string | null | undefined): void {
  pageAccount = id && !isImpersonationSession() ? id : null;
}

/** What each app does when the page has to close, and what it must not hand to the next person. */
export function setAccountHandlers(
  handlers: { close: () => void; forget: () => void } | null
): void {
  closePage = handlers?.close ?? null;
  forgetPerson = handlers?.forget ?? null;
}

/** Note who is signed in now. A sign-in does this BEFORE its Store cookie is asked for. */
export function recordAccount(id: string | null | undefined, isSignIn = false): void {
  if (!id || isImpersonationSession()) return;
  const last = lastAccount();
  if (last ? last !== id : isSignIn) forgetPerson?.();
  if (last === id && !isSignIn) return;
  try {
    localStorage.setItem(ACCOUNT_KEY, `${id} ${Date.now()}.${Math.random()}`);
  } catch {
    /* storage is blocked: the check before each exchange still compares */
  }
}

/**
 * Does the first answer of `/auth/me` on a page name somebody else than the last sign-in in this browser? (A page that is already
 * open closes for such an answer instead.)
 */
export function isNotLastAccount(user: unknown): boolean {
  const id = (user as { id?: unknown } | null)?.id;
  const last = lastAccount();
  if (pageAccount || !last || typeof id !== 'string') return false;
  return last !== id && !isImpersonationSession();
}

/** May this page still send requests? If somebody else signed in meanwhile it closes instead. */
export function pageMayAct(): boolean {
  const last = lastAccount();
  if (!pageAccount || !last || last === pageAccount) return true;
  closePage?.();
  return false;
}

/** Is this token for the account of this page? If not, the page closes and the token must not be used. */
export function ownsToken(accessToken: string): boolean {
  if (!pageAccount || tokenSubject(accessToken) === pageAccount) return true;
  closePage?.();
  return false;
}

/**
 * The requests of one action: every send, a repeat after a renewal included, is for the account the action began with. After a
 * change nothing is sent and the caller gets a plain 401.
 */
export function requestsOfThisPage() {
  const account = pageAccount;
  const mayAct = () => (!account || account === pageAccount) && pageMayAct();
  return {
    mayAct,
    send: (url: string, init: RequestInit): Promise<Response> =>
      mayAct()
        ? fetch(url, init)
        : Promise.resolve(
            new Response(JSON.stringify({ success: false, error: { code: 'ACCOUNT_CHANGED' } }), {
              status: 401,
            })
          ),
  };
}

/** Another tab signed somebody in: close at once instead of at the next request, also when the browser brings an old page back. */
export function watchAccount(): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === ACCOUNT_KEY) pageMayAct();
  };
  const onShow = () => void pageMayAct();
  window.addEventListener('storage', onStorage);
  window.addEventListener('pageshow', onShow);
  return () => {
    window.removeEventListener('storage', onStorage);
    window.removeEventListener('pageshow', onShow);
  };
}
