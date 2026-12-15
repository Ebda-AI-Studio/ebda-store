import { IDENTITY_LIVE_TIMEOUT_MS, isEndedRequestError } from './identity-timeout';
import { SharedFlight } from './shared-flight';

/**
 * Short-lived cache + single-flight for the account-state half of the LIVE identity check.
 *
 * Why it exists (BE:E-1, the admin stall): a dashboard fires 4-6 parallel writes/sensitive reads, each one used to ask the
 * identity service for the same account's state while holding a pooled DB client. One answer per account is enough for all of them.
 *
 * STALENESS CLASS: NEVER-stale (account suspension, role change). A TTL alone is NOT sufficient, so:
 *  - only a POSITIVE answer (account exists and is `active`) is cached; a suspended, inactive, unknown or failed answer is never
 *    stored, so the next request asks again;
 *  - every Store path that changes that state (`setAccountStatus`, `setAccountRole`, `revokeIdentityUser`, `eraseIdentityUser`
 *    in lib/identity-client.ts) calls {@link invalidateAccountState} on this isolate, in `finally`;
 *  - session REVOCATION is deliberately NOT cached here: `isRevoked` is asked on every live request (it is the logout path,
 *    and a logout made at the identity service never reaches this isolate);
 *  - RESIDUAL (Ruling FP-4, accepted): a suspension, role change or deletion made through another Worker isolate, or directly at
 *    the identity service, is seen after at most {@link LIVE_IDENTITY_TTL_MS} (30 s). Cost if wrong: a just-suspended merchant
 *    keeps acting for up to 30 s on an isolate that cached them as active.
 */
export const LIVE_IDENTITY_TTL_MS = 30_000;
const MAX_ENTRIES = 2_000;

const cache = new Map<string, { exp: number; value: unknown }>();
/**
 * A little above the budget the read itself has (IDENTITY_LIVE_TIMEOUT_MS): a living read always ends first, so only a read that
 * can no longer end is replaced.
 */
const flight = new SharedFlight<unknown>(IDENTITY_LIVE_TIMEOUT_MS + 500);
let changes = 0;

/**
 * Counts the account changes seen on this isolate. A caller that compares it before and after its identity questions knows
 * whether an account was suspended, signed out or deleted while the answers were on their way, and asks again.
 */
export const accountChangesSeen = (): number => changes;

/**
 * The cached positive account state for `userId`, else `load()` (one load per account, shared by every concurrent caller; a
 * cancelled request no longer blocks the next one, see lib/shared-flight.ts). `isCacheable` decides whether the fresh answer may
 * be stored. A failed load is passed on and never stored.
 */
export async function accountStateCached<T>(
  userId: string,
  load: () => Promise<T>,
  isCacheable: (value: T) => boolean
): Promise<T> {
  const hit = cache.get(userId);
  if (hit && hit.exp > Date.now()) return hit.value as T;
  if (hit) cache.delete(userId);
  const read = async (): Promise<T> => {
    const before = changes;
    const value = await load();
    // Not stored when an account changed while the load was in flight: the answer may be from before the change.
    if (isCacheable(value) && changes === before) {
      if (cache.size >= MAX_ENTRIES) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
      cache.set(userId, { exp: Date.now() + LIVE_IDENTITY_TTL_MS, value });
    }
    return value;
  };
  try {
    return (await flight.run(userId, read)) as T;
  } catch (e) {
    // The request that started the read is over and took the answer with it. This is a pure read, so ask once more.
    if (!isEndedRequestError(e)) throw e;
    flight.delete(userId);
    return (await flight.run(userId, read)) as T;
  }
}

/** Drop the cached state of an account (call on suspend, role change, delete). */
export function invalidateAccountState(userId: string): void {
  changes += 1;
  cache.delete(userId);
  flight.delete(userId);
}

/** Test seam: forget everything (called by the identity test seams). */
export function resetLiveIdentityCache(): void {
  cache.clear();
  flight.clear();
}
