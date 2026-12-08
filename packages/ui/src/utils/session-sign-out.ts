import { SessionBusyError, takeSessionTurn } from './session-turn';

/** A sign-out the server has not confirmed yet (see `performLogout` in each app). The value is the token to revoke, if any. */
export const PENDING_LOGOUT_KEY = 'pendingLogout';

/**
 * Send the pending sign-out in its own turn: it clears cookies, so it may not mix with a renewal or a newer sign-in.
 *
 * BOTH ends must confirm: the identity service (revokes the session for every Ebda product) and the Store API (clears its cookie).
 * A sign-out that reached only one stays pending and is sent again.
 */
export async function sendPendingLogout(
  apiUrl: string,
  identityLogout: (signal: AbortSignal) => Promise<unknown>
): Promise<boolean> {
  try {
    return await takeSessionTurn('sign-out', async signal => {
      const refreshToken =
        typeof window !== 'undefined' ? localStorage.getItem(PENDING_LOGOUT_KEY) : '';
      if (refreshToken === null) return true; // somebody signed in while this one waited
      const storeLogout = async () => {
        const res = await fetch(`${apiUrl}/auth/logout`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refreshToken: refreshToken || null }),
          signal,
        });
        if (!res.ok) throw new Error('The Store did not confirm the sign-out');
      };
      const ends = await Promise.allSettled([identityLogout(signal), storeLogout()]);
      const confirmed = ends.every(end => end.status === 'fulfilled');
      if (confirmed && typeof window !== 'undefined') localStorage.removeItem(PENDING_LOGOUT_KEY);
      return confirmed;
    });
  } catch (error) {
    if (error instanceof SessionBusyError) return false; // it stays pending
    throw error;
  }
}

/** Sign out: note it as pending BEFORE the request, so a sign-out that does not get through is not undone by the next check. */
export function startLogout(
  apiUrl: string,
  refreshToken: string | null,
  identityLogout: (signal: AbortSignal) => Promise<unknown>
): Promise<boolean> {
  if (typeof window !== 'undefined') localStorage.setItem(PENDING_LOGOUT_KEY, refreshToken ?? '');
  return sendPendingLogout(apiUrl, identityLogout);
}
