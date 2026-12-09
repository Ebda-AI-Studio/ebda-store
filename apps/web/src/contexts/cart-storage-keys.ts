/**
 * Where the shop keeps the shopper's cart in local storage. The name says Ebda (it used to start with the old product name):
 *   ebda-store-cart:<store id>             the cart lines
 *   ebda-store-cart:<store id>:bundles     the bundle lines shown before the server answers
 *   ebda-store-cart:<store id>:adding      what is being added at this moment
 * A browser that still holds the OLD names keeps its cart: the new key is read first, else the old one is moved over (the
 * old key is removed only after the new one was written), and only the new names are ever written.
 */
export const CART_KEY_PREFIX = 'ebda-store-cart';
const OLD_CART_KEY_PREFIX = 'force-store-cart';
/** The key before a store is known (a guest on the platform domain). */
export const FLAT_CART_STORAGE_KEY = CART_KEY_PREFIX;
const OLD_FLAT_CART_STORAGE_KEY = OLD_CART_KEY_PREFIX;

export function cartStorageKeyFor(storeId: string | undefined): string {
  return storeId && storeId !== 'demo' ? `${CART_KEY_PREFIX}:${storeId}` : FLAT_CART_STORAGE_KEY;
}

const SUFFIXES = ['', ':bundles', ':adding'] as const;

/**
 * Move a cart saved under the old names to the new ones. Safe to call any number of times: a value already under the new
 * name wins and the old copy is dropped; a storage that throws (private mode) leaves everything as it was.
 */
export function adoptOldCartKeys(cartStorageKey: string): void {
  try {
    const oldKey = cartStorageKey.replace(CART_KEY_PREFIX, OLD_CART_KEY_PREFIX);
    if (oldKey === cartStorageKey) return;
    for (const suffix of SUFFIXES) {
      const from = `${oldKey}${suffix}`;
      const old = localStorage.getItem(from);
      if (old === null) continue;
      const to = `${cartStorageKey}${suffix}`;
      if (localStorage.getItem(to) === null) localStorage.setItem(to, old);
      localStorage.removeItem(from);
    }
  } catch {
    /* no storage here: the cart simply starts empty, as before */
  }
}

/** The flat key (no store) is not kept once a store is known: it would show one store's cart in another (old behaviour). */
export function purgeFlatCartKeys(): void {
  try {
    localStorage.removeItem(OLD_FLAT_CART_STORAGE_KEY);
    localStorage.removeItem(FLAT_CART_STORAGE_KEY);
  } catch {
    /* no storage here */
  }
}
