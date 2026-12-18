/**
 * Per-tab caches of what ONE shopper may see (the buyer's own card prices) register here and are emptied on every identity
 * change: sign-in, sign-out, a different buyer, a different store. The AuthProvider fires it; a cache must not depend on a
 * component being mounted at that moment (a sign-out on the account page has no product card on screen). A module of its own so
 * the cache and the provider never import each other.
 */
const listeners = new Set<() => void>();

export function onIdentityChange(listener: () => void): void {
  listeners.add(listener);
}

export function identityChanged(): void {
  listeners.forEach(l => l());
}
