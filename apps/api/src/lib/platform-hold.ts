/**
 * Does the platform itself hold this store (SUSPEND-TWO-HOLDS-1222)? A billing pause can be on the same store at the same time; the
 * hold wins wherever the two would answer differently, because only an admin ends it.
 *
 * The status decides first: a mark left on an open store (the previous release opened it without knowing the mark) holds nothing. A
 * suspended store with no reason at all is held: we do not know why, so nothing but an admin may open it.
 */
export function heldByPlatform(store: {
  status: string;
  billingSuspendedReason?: string | null;
  platformSuspendedReason?: string | null;
}): boolean {
  if (store.status !== 'suspended') return false;
  return store.platformSuspendedReason != null || store.billingSuspendedReason == null;
}
