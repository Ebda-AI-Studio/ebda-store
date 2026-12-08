/**
 * Reading one answer about the session, the same way in the admin and the orders app: signed in, really signed out, or
 * unknown. Unknown (no answer, a time-out, 429, 5xx, a page that is not ours) is never read as either of the other two.
 */

/** How long a session check waits for one answer. */
const SESSION_ANSWER_LIMIT_MS = 15_000;

/**
 * Does this answer really end the session? A 401 does; another 4xx only with one of our own error codes (a block page of a
 * proxy or a mis-routed request has none). Everything else says nothing about the session.
 */
export function isClearSessionRefusal(status: number, code: string | null): boolean {
  if (status === 401) return true;
  if (status < 400 || status >= 500 || [408, 425, 429].includes(status)) return false;
  // Our clients' own placeholders for "the answer had no readable code".
  return code !== null && code !== 'REQUEST_FAILED' && code !== 'SESSION_FAILED';
}

/** `GET /auth/me`, read to the end. `status` 0 = no answer within the limit; `code` only from our own error envelope. */
interface MeAnswer {
  status: number;
  /** Set only by a success that names a user: a 200 of a captive portal or a cut-off body is not "signed in". */
  user: unknown;
  code: string | null;
}

export async function readMe(apiUrl: string): Promise<MeAnswer> {
  const accessToken = typeof window !== 'undefined' ? localStorage.getItem('accessToken') : null;
  const headers: Record<string, string> = {};
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  const limit = new AbortController();
  const timer = setTimeout(() => limit.abort(), SESSION_ANSWER_LIMIT_MS);
  try {
    const res = await fetch(`${apiUrl}/auth/me`, {
      credentials: 'include',
      headers,
      signal: limit.signal,
    });
    const body = (await res.json().catch(() => null)) as {
      data?: { user?: unknown };
      error?: { code?: unknown };
    } | null;
    const code = body?.error?.code;
    return {
      status: res.status,
      user: res.ok ? (body?.data?.user ?? null) : null,
      code: typeof code === 'string' ? code : null,
    };
  } catch {
    return { status: 0, user: null, code: null };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Our API refusing the account itself: 404 NOT_FOUND = the user row is gone (#2283), 403 = the account may not be used. The
 * same status from an edge or platform page carries no API envelope and says nothing about the identity.
 */
export function isAccountRefused(me: MeAnswer): boolean {
  return (me.status === 404 && me.code === 'NOT_FOUND') || (me.status === 403 && me.code !== null);
}

/**
 * What a renewal proved: a token = refreshed, null = a clear refusal, a throw or no answer within the limit = neither.
 *
 * The limit stops the WAITING, never the renewal itself: its answer may carry the next session cookie. It stays the one renewal
 * in flight, and the next attempt joins it instead of starting a second.
 */
export function renewalOutcome(
  renewal: Promise<string | null>
): Promise<'refreshed' | 'rejected' | 'throttled'> {
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve('throttled'), SESSION_ANSWER_LIMIT_MS);
    renewal
      .then(
        token => resolve(token !== null ? 'refreshed' : 'rejected'),
        () => resolve('throttled')
      )
      .finally(() => clearTimeout(timer));
  });
}

/**
 * The identity service confirmed the session a moment ago, so an unexplained refusal of its fresh token is no sign-out: it is
 * passed on as a plain error (= unknown). A named refusal (revoked, suspended, sign in again) is passed on as it is.
 */
export async function exchanged(exchange: Promise<unknown>): Promise<void> {
  try {
    await exchange;
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === 'TOKEN_INVALID') {
      throw new Error('The fresh token was not accepted yet');
    }
    throw error;
  }
}
