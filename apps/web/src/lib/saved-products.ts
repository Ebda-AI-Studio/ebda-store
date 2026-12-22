'use client';

/**
 * Which products the signed-in shopper has saved, for every heart in the tab: ONE request per shopper and store, however many
 * cards the page shows, and none for a guest. Without it a heart is empty after a reload although the product is saved
 * (WISHLIST-HEART-1222). Fail-silent: a list that did not load leaves the hearts empty, as before.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { api } from '@/lib/api';
import { useOptionalAuth } from '../contexts/AuthContext';
import { useStore } from '../contexts/StoreContext';
import { onIdentityChange } from './identity-change';

const RETRY_AFTER_MS = 30_000;

/** `<shopper id>|<store id>` whose list `saved` holds: another shopper on the same tab never sees it. */
let owner: string | null = null;
const saved = new Map<string, boolean>();
/** Bumped when the list is forgotten: an answer still under way for the earlier shopper is dropped. */
let generation = 0;
let failedAt = 0;
let timesForgotten = 0;

const listeners = new Set<() => void>();
const notify = () => listeners.forEach(l => l());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

function forget(): void {
  generation += 1;
  timesForgotten += 1;
  owner = null;
  failedAt = 0;
  saved.clear();
  // The hearts on screen ask again: their effect runs before the AuthProvider's, which clears what they just asked for.
  notify();
}
onIdentityChange(forget);

async function load(scope: string): Promise<void> {
  if (owner === scope && (failedAt === 0 || Date.now() - failedAt < RETRY_AFTER_MS)) return;
  if (owner !== scope) saved.clear();
  owner = scope;
  failedAt = 0;
  const asking = ++generation;
  // On a page load the AuthProvider's effect forgets the list in the same flush, after the hearts asked: send only what survives it.
  await Promise.resolve();
  if (asking !== generation) return;
  try {
    const res = await api.get<{ items: Array<{ product: { id: string } }> }>('/wishlist?view=ids');
    if (asking !== generation) return;
    if (!res.success || !res.data) throw new Error('wishlist not loaded');
    // A tap made while this was under way is newer than the answer.
    for (const { product } of res.data.items)
      if (!saved.has(product.id)) saved.set(product.id, true);
  } catch {
    if (asking !== generation) return;
    failedAt = Date.now();
  }
  notify();
}

/** Whose list this is, to be taken before a save or removal is sent and handed to `recordSaved` with its answer. */
export const savedListMark = (): number => timesForgotten;

/**
 * The server saved or removed this product: every heart of it on the page follows. An answer to a request sent before the shopper
 * changed (`mark`) is dropped: it is about someone else's list.
 */
export function recordSaved(productId: string, isSaved: boolean, mark: number): void {
  if (mark !== timesForgotten) return;
  saved.set(productId, isSaved);
  notify();
}

/** Is this product in the shopper's wishlist? Null when nobody is signed in. `productId` null asks for nothing. */
export function useSavedProduct(productId: string | null): boolean | null {
  const auth = useOptionalAuth();
  const { store } = useStore();
  const scope = auth?.isAuthenticated && auth.user?.id ? `${auth.user.id}|${store.id}` : null;
  const isSaved = useSyncExternalStore(
    subscribe,
    () => productId !== null && owner === scope && saved.get(productId) === true,
    () => false
  );
  const forgotten = useSyncExternalStore(
    subscribe,
    () => timesForgotten,
    () => 0
  );
  useEffect(() => {
    if (scope && productId !== null) void load(scope);
  }, [scope, productId, forgotten]);
  return scope ? isSaved : null;
}
