'use client';

import { localizeHref, splitLocalePrefix } from '../lib/locale-paths';
import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { useToast } from '@ebda/ui';
import type { PublicGoldPricing } from '@ebda/shared';
import { api } from '@/lib/api';
import { randomUuid } from '@/lib/uuid';
import { trackConfirmedAdd, trackConfirmedBundleAdd } from '@/lib/track-cart-add';
import { classifyBundleCartError, bundleCartErrorCopy } from '@/lib/bundle-cart-errors';
import { useLanguage } from './LanguageContext';
import { useStore } from './StoreContext';

import { cartUpdateErrorKind } from '../app/cart/cart-update-error';
import { readLocalCart, toSyncPayload } from './cart-hydration';
import {
  FLAT_CART_STORAGE_KEY,
  adoptOldCartKeys,
  cartStorageKeyFor,
  purgeFlatCartKeys,
} from './cart-storage-keys';
import {
  ADD_LIMIT_MS,
  LEFT_ADD_WAITS_MS,
  closeAdd,
  deliverAdd,
  dropAddMark,
  hasLanded,
  openAdd,
  readAddMarks,
  readCartInTime,
  saveAddMark,
  withPendingAdds,
  withoutPendingAdds,
  type AddMark,
  type PendingLine,
} from './cart-pending';
import { SKIPPED, createLineChanges } from './cart-line-changes';
import { cartTotals, mapServerItem, sameLine, type ServerCartItem } from './cart-lines';

export interface CartItem {
  // Server cart_item row id once the item is synced. Before the first
  // server round-trip (e.g. on an offline add) this holds the productId
  // so optimistic UI still has a stable key.
  id: string;
  productId: string;
  name: string;
  nameAr?: string;
  price: number;
  quantity: number;
  image?: string;
  slug: string;
  category?: string;
  variantId?: string;
  /** Resolved variant label (e.g. "Red / Large") for display on the cart page. */
  variantTitle?: string;
  variantTitleAr?: string;
  /** Personalisation text (e.g. a name to embroider). Part of the line identity — see `sameLine`. */
  note?: string;
  /**
   * #1766 — the merchant deleted this product. The line is shown as "no
   * longer available", excluded from `total`/`itemCount`, and must be removed
   * before checkout (the server refuses the order while it remains).
   */
  unavailable?: boolean;
  /** Set only when the line asks for more than is left (0 = out of stock): it blocks checkout until lowered or removed. */
  stockLeft?: number;
  /** Retail list price when the server priced this line differently (tier / group), for a struck-through "was" price. */
  listPrice?: number;
  /** Where the charged price came from: 'base' (retail), 'tier' (quantity break) or 'group' (wholesale group). */
  priceSource?: 'base' | 'tier' | 'group';
  priceTierMinQty?: number;
  priceLadderTopMinQty?: number;
  /** B2B minimum order quantity: true when this product's total quantity in the cart is below it. */
  belowMoq?: boolean;
  moqRequired?: number;
  /** Product made-to-order lead time (business days); read by the checkout's delivery date chips. */
  leadTimeDays?: number;
  /** Gold line (B5-17): its price moved since it was added; shown until the shopper continues. */
  priceChanged?: boolean;
  /** The unit price the shopper was last shown for a moved gold line. */
  previousPrice?: number;
  /** Public gold pricing for the line (karat, weight, today's rate), for the rate line. */
  gold?: PublicGoldPricing;
}

/**
 * A bundle line in the cart — the box the customer bought, priced and
 * displayed as ONE row (see `CartBundleView` on the API). Never expose the
 * per-component allocated shares to the customer; those exist only for
 * admin/picking/accounting. `id` is the `CartBundle` row id (what
 * `DELETE /public/cart/bundles/:cartBundleId` takes), distinct from
 * `bundleId` (the catalog `Bundle` id) — same distinction as `CartItem.id`
 * vs `.productId`.
 */
export interface CartBundle {
  id: string;
  bundleId: string;
  name: string;
  nameAr?: string;
  image?: string;
  quantity: number;
  unitPrice: number;
  total: number;
  available: number;
  /** Checkout refuses this box: listed so it can be removed, not counted, and it blocks the order. */
  unavailable?: boolean;
}

// Shape returned by GET /public/cart's `bundles` array (CartBundleView).
interface ServerCartBundle {
  id: string;
  bundleId: string;
  name: string;
  nameAr: string | null;
  image: string | null;
  quantity: number;
  unitPrice: number;
  total: number;
  available: number;
  unavailable?: boolean;
}

/** The cart as the API answers it: the lines are mapped by `mapServerItem` / `mapServerBundle`. */
type ServerCart = {
  items: Array<Pick<ServerCartItem, 'productId' | 'variantId' | 'note' | 'quantity'>>;
  bundles?: ServerCartBundle[];
};
type LinkAction = { label: string; busyLabel: string; href: string };
/** An open message whose link waits for the adds under way; `duration` counts from the moment the link works. */
type LinkToast = { id: string; action: LinkAction; duration: number };

interface CartContextType {
  items: CartItem[];
  bundles: CartBundle[];
  isReady: boolean;
  addItem: (item: Omit<CartItem, 'quantity' | 'productId'>, quantity?: number) => Promise<boolean>;
  removeItem: (id: string) => Promise<void>;
  updateQuantity: (id: string, quantity: number) => Promise<void>;
  /** Add a bundle to the cart as its own row (never expanded into items). */
  addBundle: (
    bundleId: string,
    quantity?: number,
    /** for the AddToCart pixel: the bundle's name + unit price (integer minor units) */
    pixel?: { name: string; price: number }
  ) => Promise<boolean>;
  /** Remove one bundle line — `id` is the CartBundle row id, not bundleId. */
  removeBundle: (id: string) => Promise<void>;
  clearCart: () => Promise<void>;
  syncCartToBackend: () => Promise<void>;
  /** Refetch the server cart and update local state. */
  refetchCart: () => Promise<void>;
  /** True while any gold line's price moved since it was added (Ruling B5-17). */
  priceChanged: boolean;
  /** The shopper continues at the new price: the server re-quotes the gold lines, then the cart refreshes. */
  acknowledgePrices: () => Promise<void>;
  itemCount: number;
  total: number;
}

const CartContext = createContext<CartContextType | undefined>(undefined);

// Per-store localStorage key. Path-based stores (<slug>.ebda.app)
// share one origin, so a flat cart key bled one store's guest
// cart into another on the same browser (visual-only — the server cart is
// already storeId-scoped, but the optimistic first paint showed the wrong
// store's items). Namespacing by store.id isolates each store's cached cart.
// The key names, the move from the old names and the purge of the flat key live in cart-storage-keys.ts.
/** Bundle lines' pre-paint cache, beside the items key (#1563). */
export function bundlesStorageKeyFor(cartStorageKey: string): string {
  return `${cartStorageKey}:bundles`;
}

/** This browser holds cart lines that the start-up of the cart may still have to send to the server. */
export const hasLocalCart = (storeId: string): boolean => {
  const key = cartStorageKeyFor(storeId);
  adoptOldCartKeys(key); // a cart under the old name counts too
  return readLocalCart(key).length > 0;
};

function mapServerBundle(bundle: ServerCartBundle): CartBundle {
  return {
    id: bundle.id,
    bundleId: bundle.bundleId,
    name: bundle.name,
    nameAr: bundle.nameAr ?? undefined,
    image: bundle.image ?? undefined,
    quantity: bundle.quantity,
    unitPrice: bundle.unitPrice,
    total: bundle.total,
    available: bundle.available,
    unavailable: bundle.unavailable === true ? true : undefined,
  };
}

export function CartProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<CartItem[]>([]);
  const [bundles, setBundles] = useState<CartBundle[]>([]);
  const [isReady, setIsReady] = useState(false);
  const migratedRef = useRef(false);
  // The lines of the last cart the SERVER gave us (a read or an accepted change). A refused or throttled change goes back to
  // THIS, never to what the screen showed: with quick taps the screen already holds the next optimistic number.
  const acceptedRef = useRef<CartItem[]>([]);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const { t, language } = useLanguage();
  // On the platform domain root (ebda.app/) there is no resolved
  // store, so `store.id` is the 'demo' sentinel and ApiClient never gets an
  // X-Store-ID. Calling GET /public/cart in that state 400s with
  // STORE_NOT_RESOLVED (~115x/day in Sentry). Gate every cart round-trip on a
  // real store; without one the cart is purely localStorage until a store
  // resolves (deps re-run hydrate when it does).
  const { store } = useStore();
  const hasStore = !!store?.id && store.id !== 'demo';
  // Storage key is per-store; recomputed when the store resolves so each store
  // reads/writes only its own cached cart.
  const cartStorageKey = cartStorageKeyFor(store?.id);

  // Fast first paint: load cached items from localStorage before the server
  // round-trip. These are overwritten once the authoritative cart arrives.
  // Re-runs when the store (and thus the key) resolves so we paint the right
  // store's cache, not a stale sibling's. One-time: purge the old flat key.
  useEffect(() => {
    try {
      if (cartStorageKey !== FLAT_CART_STORAGE_KEY) purgeFlatCartKeys();
      adoptOldCartKeys(cartStorageKey);
      const saved = localStorage.getItem(cartStorageKey);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          setItems(parsed as CartItem[]);
          acceptedRef.current = parsed as CartItem[];
        }
      }
      // Bundles pre-paint too (#1563) — a bundle-only cart showed "Your cart
      // is empty" until GET /public/cart landed. Separate key so the items
      // key keeps its array shape for readLocalCart + the guest migration.
      const savedBundles = localStorage.getItem(bundlesStorageKeyFor(cartStorageKey));
      if (savedBundles) {
        const parsed = JSON.parse(savedBundles);
        if (Array.isArray(parsed)) {
          setBundles(parsed as CartBundle[]);
        }
      }
    } catch {
      // Corrupt JSON -- ignore.
    }
  }, [cartStorageKey]);

  // Adds without an answer (contexts/cart-pending.ts): their lines, their ids, whether several ran at the same time since the
  // last clean read (their answers may arrive in the wrong order), and how many have been answered so far.
  const pendingLinesRef = useRef<PendingLine[]>([]);
  const openAddsRef = useRef(new Set<string>());
  const mixedRef = useRef(false);
  const settledRef = useRef(0);

  // Quantity changes and removals without an answer (contexts/cart-line-changes.ts).
  const changesRef = useRef(createLineChanges());

  // Emptying the cart: an answer to a write that started before it may still arrive, and is not to be shown.
  const emptiedRef = useRef({ times: 0, sending: null as Promise<unknown> | null });
  // The start-up sending the browser's old copy to the server, while it is on its way: an emptying must go after it.
  const migratingRef = useRef<Promise<unknown> | null>(null);
  const addBornRef = useRef(new Map<string, number>());

  /**
   * Show a cart the server just gave us and remember it as the one to go back to. Adds without an answer stay on top of it.
   * `fresh`: a plain read that no answer overtook, so it holds every add answered before it.
   */
  const applyServerCart = useCallback((cart: ServerCart, fresh = false) => {
    const next = (cart.items as ServerCartItem[]).map(mapServerItem);
    acceptedRef.current = next;
    if (openAddsRef.current.size === 0 && (fresh || !mixedRef.current)) {
      pendingLinesRef.current = [];
      mixedRef.current = false;
    }
    setItems(changesRef.current.over(withPendingAdds(next, pendingLinesRef.current)));
    setBundles(((cart.bundles as ServerCartBundle[] | undefined) ?? []).map(mapServerBundle));
  }, []);

  // Reads are numbered as they start: one that started before the last one shown is older.
  const readsRef = useRef({ started: 0, shown: 0 });
  const refetchCart = useCallback(async () => {
    if (!hasStore) return;
    // A read that an add's or a line change's answer overtook may be older than that answer: read once more. Overtaken
    // again, it is dropped: whatever overtook it showed its own cart, and re-reads if that was not enough.
    for (let tries = 0; tries < 2; tries += 1) {
      // never read past an emptying that is still on its way: the read could hold the lines being removed
      if (emptiedRef.current.sending) await emptiedRef.current.sending;
      const settledBefore = settledRef.current;
      const read = ++readsRef.current.started;
      const res = await api.getCart();
      if (!res.success || !res.data?.cart) return;
      if (settledRef.current !== settledBefore) continue;
      if (read > readsRef.current.shown) {
        readsRef.current.shown = read;
        applyServerCart(res.data.cart, true);
      }
      return;
    }
  }, [hasStore, applyServerCart]);

  // Hydrate from the server cart. If the server cart is empty but we have
  // local items (pre-fix users or guests who added items before hydration),
  // migrate them to the server so checkout + order creation work.
  useEffect(() => {
    let cancelled = false;

    async function hydrate() {
      // No resolved store (platform root) -> skip the server cart entirely;
      // the localStorage cart is still painted and isReady unblocks the UI.
      if (!hasStore) {
        if (!cancelled) setIsReady(true);
        return;
      }
      try {
        const settledBefore = settledRef.current;
        const emptiedBefore = emptiedRef.current.times;
        const read = ++readsRef.current.started; // numbered like every re-read
        const res = await api.getCart();
        // emptied meanwhile: this answer is old, and the emptying shows its own result (or re-reads if refused)
        if (cancelled || emptiedRef.current.times !== emptiedBefore) return;
        if (!res.success || !res.data?.cart) {
          return;
        }

        // A cart holding ONLY bundles (no loose items) is valid — don't treat
        // it as empty and try to migrate the guest's local items over it.
        const serverCart: ServerCart = res.data.cart;
        const hasServerContent =
          serverCart.items.length > 0 || (serverCart.bundles ?? []).length > 0;

        // Read localStorage directly instead of the React state `items` so we
        // don't need it in the effect deps (which would re-run the migration).
        const localItems = readLocalCart(cartStorageKey);

        if (!hasServerContent && localItems.length > 0 && !migratedRef.current) {
          migratedRef.current = true;
          const syncPayload = toSyncPayload(localItems);
          if (syncPayload.length > 0) {
            const sent = api.syncCart(syncPayload);
            migratingRef.current = sent.catch(() => {});
            await sent;
          }
          if (cancelled) return;
          await refetchCart();
        } else if (settledRef.current !== settledBefore) {
          await refetchCart(); // a write was answered while this read was under way: the read may be older
        } else if (read > readsRef.current.shown) {
          readsRef.current.shown = read;
          applyServerCart(res.data.cart, true);
        }
      } catch {
        // Network error -- keep whatever was loaded from localStorage.
      } finally {
        if (!cancelled) setIsReady(true);
      }
    }

    hydrate();
    return () => {
      cancelled = true;
    };
  }, [refetchCart, hasStore, cartStorageKey]);

  // Persist to localStorage so the next page load can paint the cart
  // instantly while the server round-trip is in flight.
  useEffect(() => {
    if (!isReady) return;
    try {
      // never an add without an answer: an empty server cart gets this copy through /cart/sync, on top of the add itself
      const stored = withoutPendingAdds(items, pendingLinesRef.current);
      localStorage.setItem(cartStorageKey, JSON.stringify(stored));
      localStorage.setItem(bundlesStorageKeyFor(cartStorageKey), JSON.stringify(bundles));
    } catch {
      // Quota exceeded or storage disabled -- non-fatal.
    }
  }, [items, bundles, isReady, cartStorageKey]);

  /** The address of a page of this shop, in the language of the page the shopper is on (LOCALE-PATHS-1). */
  const localized = (path: string) =>
    typeof window === 'undefined'
      ? path
      : localizeHref(path, splitLocalePrefix(window.location.pathname)?.locale ?? null);

  // Every open message with a link out of the page. Leaving while an add is under way is never offered, so the links of ALL
  // messages follow ONE question: is any add still without an answer? Nothing takes the shopper to a page later by itself.
  const linkToastsRef = useRef<LinkToast[]>([]);
  const trackLink = (link: LinkToast) => {
    linkToastsRef.current = [...linkToastsRef.current, link];
  };
  const updateLinks = useCallback(() => {
    const busy = openAddsRef.current.size > 0;
    for (const { id, action, duration } of linkToastsRef.current) {
      toastRef.current.updateToast(id, {
        action: { ...action, busy },
        duration: busy ? 0 : duration, // a message that waits stays; its time starts when its link works
      });
    }
    // Old ones are forgotten only once their link works: one that still waits would say "adding" until closed by hand.
    if (!busy) linkToastsRef.current = linkToastsRef.current.slice(-20);
  }, []);

  const beginAdd = useCallback(
    (mark: AddMark) => {
      if (openAddsRef.current.size > 0) mixedRef.current = true;
      openAddsRef.current.add(mark.id);
      addBornRef.current.set(mark.id, emptiedRef.current.times);
      changesRef.current.begin('add');
      saveAddMark(cartStorageKey, mark);
      updateLinks();
    },
    [cartStorageKey, updateLinks]
  );

  /** Trust an answer for the lines it changed only (`own`): the rest of its cart may be older than what is shown. */
  const showOwnLines = useCallback((cart: ServerCart | null, own: (i: CartItem) => boolean) => {
    if (cart) {
      const mine = (cart.items as ServerCartItem[]).map(mapServerItem).filter(own);
      const kept = acceptedRef.current.flatMap(i =>
        own(i) ? mine.filter(m => m.id === i.id) : [i]
      );
      acceptedRef.current = [...kept, ...mine.filter(m => !kept.some(k => k.id === m.id))];
    }
    setItems(
      changesRef.current.over(withPendingAdds(acceptedRef.current, pendingLinesRef.current))
    );
  }, []);

  /**
   * The add has its answer: `cart` when it landed, `line` what it added (none for a bundle). The last of several re-reads
   * the cart (their answers may cross).
   */
  const endAdd = useCallback(
    (id: string, cart: ServerCart | null, line?: CartItem) => {
      openAddsRef.current.delete(id);
      settledRef.current += 1;
      dropAddMark(cartStorageKey, id);
      const last = openAddsRef.current.size === 0;
      const write = changesRef.current.done('add');
      const emptied = addBornRef.current.get(id) !== emptiedRef.current.times;
      addBornRef.current.delete(id);
      if (emptied) {
        // answered before the cart was emptied, or after: only a new read can tell what the server holds
        void refetchCart().catch(() => {});
        if (last) updateLinks();
        return;
      }
      if (cart && !write.crossed) applyServerCart(cart);
      else {
        showOwnLines(cart, i => !!line && sameLine(i, line));
        if (cart && !line)
          setBundles(((cart.bundles as ServerCartBundle[] | undefined) ?? []).map(mapServerBundle));
      }
      if (!last) return;
      if (mixedRef.current || !cart || (write.crossed && write.allDone))
        void refetchCart().catch(() => {});
      updateLinks();
    },
    [cartStorageKey, applyServerCart, refetchCart, updateLinks, showOwnLines]
  );

  const cartAction = (): LinkAction => ({
    label: t('View cart', 'شوف السلة'),
    busyLabel: t('Adding…', 'بنضيف…'),
    href: localized('/cart'),
  });

  /** Show a message with a link, in place of `instead` when given. */
  const showWithLink = (
    message: { type: 'warning' | 'info'; title: string; message: string },
    action: LinkAction,
    duration: number,
    instead?: string
  ) => {
    const busy = openAddsRef.current.size > 0;
    const full = { ...message, duration: busy ? 0 : duration, action: { ...action, busy } };
    const id = instead
      ? toastRef.current.replaceToast(instead, full)
      : toastRef.current.addToast(full);
    trackLink({ id, action, duration });
  };

  /** Nobody can say whether the add landed: say so, and what to do. */
  const showUnsure = (name: string, instead?: string) =>
    showWithLink(
      {
        type: 'warning',
        title: t('We could not confirm the add', 'مقدرناش نتأكد من الإضافة'),
        message: t(
          `${name}: check your cart before you add it again.`,
          `${name}: راجع سلتك قبل ما تضيفه تاني.`
        ),
      },
      cartAction(),
      12_000,
      instead
    );

  // The shopper left the page before (a full page load, a closed tab) while an add was under way. The browser finishes that
  // request (`keepalive`), so it is never sent again: this page shows it and waits until the server cart holds it.
  const waitForLeftAdds = async (left: AddMark[]) => {
    const opened = left.map(mark => {
      const { item } = mark;
      const shown = withPendingAdds(acceptedRef.current, pendingLinesRef.current);
      const now = item ? (shown.find(i => sameLine(i, item))?.quantity ?? 0) : 0;
      const quantity = item ? Math.max(0, mark.want - now) : 0;
      if (item && quantity > 0)
        openAdd(pendingLinesRef.current, acceptedRef.current, item, quantity);
      openAddsRef.current.add(mark.id);
      addBornRef.current.set(mark.id, emptiedRef.current.times);
      changesRef.current.begin('add');
      return { mark, quantity };
    });
    mixedRef.current = true;
    setItems(
      changesRef.current.over(withPendingAdds(acceptedRef.current, pendingLinesRef.current))
    );
    updateLinks();
    const close = ({ mark, quantity }: (typeof opened)[number], cart: ServerCart | null) => {
      if (mark.item && quantity > 0)
        closeAdd(pendingLinesRef.current, mark.item, quantity, cart !== null);
      endAdd(mark.id, cart, mark.item);
    };
    let waiting = opened;
    for (const pause of [0, ...LEFT_ADD_WAITS_MS]) {
      if (pause) await new Promise(r => setTimeout(r, pause));
      const res = await readCartInTime<ServerCart>(() => api.getCart());
      const cart = res?.success ? res.data?.cart : undefined;
      if (cart) {
        for (const o of waiting) if (hasLanded(o.mark, cart)) close(o, cart);
        waiting = waiting.filter(o => !hasLanded(o.mark, cart));
      }
      const now = Date.now();
      if (waiting.every(o => now - o.mark.at > ADD_LIMIT_MS)) break;
    }
    for (const o of waiting) {
      close(o, null);
      showUnsure((language === 'ar' && o.mark.nameAr) || o.mark.name);
    }
  };
  const waitForLeftAddsRef = useRef(waitForLeftAdds);
  waitForLeftAddsRef.current = waitForLeftAdds;
  useEffect(() => {
    if (!hasStore) return;
    // the adds of THIS page (and the ones it already waits for) are not "left"
    const left = readAddMarks(cartStorageKey).filter(m => !openAddsRef.current.has(m.id));
    if (left.length > 0) void waitForLeftAddsRef.current(left);
  }, [hasStore, cartStorageKey]);

  const addItemNow: CartContextType['addItem'] = async (item, quantity = 1) => {
    const productId = item.id;
    const line: CartItem = {
      id: productId,
      productId,
      quantity,
      name: item.name,
      nameAr: item.nameAr,
      price: item.price,
      slug: item.slug,
      image: item.image,
      category: item.category,
      variantId: item.variantId,
      // the chosen options: the line is drawn from this copy until the server answers
      variantTitle: item.variantTitle,
      variantTitleAr: item.variantTitleAr,
      note: item.note || undefined,
    };
    const name = language === 'ar' && item.nameAr ? item.nameAr : item.name;
    // before the first read of the server cart, the quantity we start from is only this browser's copy
    const startKnown = isReady;
    const mark: AddMark = {
      id: randomUuid(),
      at: Date.now(),
      want: openAdd(pendingLinesRef.current, acceptedRef.current, line, quantity),
      name: item.name,
      nameAr: item.nameAr,
      item: line,
    };
    // Optimistic update so the cart badge + drawer update immediately.
    setItems(
      changesRef.current.over(withPendingAdds(acceptedRef.current, pendingLinesRef.current))
    );
    beginAdd(mark);

    // QA-CART-UX-1: confirm AT ONCE, the same moment the header badge moves (the server answer can take seconds,
    // and a shopper with no sign of success taps again). Its cart link works only when no add is under way any more;
    // until then "adding" stands in its place. An add that fails turns its OWN message into the true error.
    const action = cartAction();
    const messageId = toastRef.current.addToast({
      type: 'success',
      title: t('Added to cart', 'اتضاف للسلة'),
      message: name,
      duration: 0,
      action: { ...action, busy: true },
    });
    trackLink({ id: messageId, action, duration: 4000 });

    const outcome = await deliverAdd<ServerCart>({
      send: signal =>
        api.addToCart(productId, quantity, item.variantId ?? undefined, line.note, signal),
      readCart: () => api.getCart(),
      holds: cart => {
        const p = pendingLinesRef.current.find(l => sameLine(l.item, line));
        if (!p || !startKnown) return 'unsure';
        if (hasLanded({ item: line, want: p.base + p.adds }, cart)) return true;
        return p.adds > quantity ? 'unsure' : false; // several adds of one line: the cart cannot tell them apart
      },
    });
    const landed = outcome.is === 'landed';
    if (!landed) linkToastsRef.current = linkToastsRef.current.filter(l => l.id !== messageId);
    closeAdd(pendingLinesRef.current, line, quantity, landed);
    endAdd(mark.id, landed ? outcome.cart : null, line);
    if (landed) {
      // the ONE AddToCart pixel for every add path: only after a confirmed add
      trackConfirmedAdd({
        productId,
        variantId: item.variantId,
        name: item.name,
        priceMinor: item.price,
        quantity,
      });
      return true;
    }

    // Centralized failure feedback: every storefront add-to-cart call site is fire-and-forget, so this returns false
    // instead of throwing; a caller that cares (e.g. the PDP conversion pixel) can branch on the result.
    if (outcome.is === 'unsure') {
      showUnsure(name, messageId);
      return false;
    }
    const code = outcome.error?.code;
    if ((code === 'PERSONALISATION_REQUIRED' || code === 'VARIANT_REQUIRED') && item.slug) {
      // A quick-add (product card, carousel, wishlist) on a product whose merchant requires personalisation, or that has
      // sizes/colours (the cart API refuses a bare variant parent, C-01): both are chosen on the product page. The message
      // LINKS there; it does not take the shopper there, who may be doing something else by now.
      showWithLink(
        {
          type: 'info',
          title:
            code === 'VARIANT_REQUIRED'
              ? t('Choose your options first', 'اختار المواصفات الأول')
              : t('Personalise it first', 'اكتب التخصيص الأول'),
          message: name,
        },
        {
          label: t('Open product', 'افتح المنتج'),
          busyLabel: t('Adding…', 'بنضيف…'),
          href: localized(`/products/${encodeURIComponent(item.slug)}`),
        },
        10_000,
        messageId
      );
      return false;
    }
    const reason = {
      stock: t(
        'No more of this item is available right now.',
        'مفيش أكتر من الكمية دي متاحة دلوقتي.'
      ),
      gone: t('This product is no longer available.', 'المنتج ده مبقاش متاح.'),
      throttled: t(
        'Too many changes at once. Try again in a moment.',
        'تغييرات كتير ورا بعض. جرّب تاني بعد لحظة.'
      ),
      general: t('Please try again.', 'جرّب تاني.'),
    }[cartUpdateErrorKind(code)];
    toastRef.current.replaceToast(messageId, {
      type: 'error',
      title: t('Unable to add to cart', 'الإضافة للسلة منفعتش'),
      message: `${name}: ${reason}`, // with several adds the shopper must see WHICH one failed
      duration: 8000,
    });
    return false;
  };
  const addItemRef = useRef(addItemNow);
  addItemRef.current = addItemNow;
  const addItem = useCallback<CartContextType['addItem']>(
    (item, quantity) => addItemRef.current(item, quantity),
    []
  );

  /** A change of a line's quantity or its removal: an add that was already accepted must not put the old number back. */
  const releaseLine = useCallback((id: string) => {
    if (openAddsRef.current.size > 0) mixedRef.current = true;
    pendingLinesRef.current = pendingLinesRef.current.filter(p => {
      const shown = itemsRef.current.find(i => i.id === id);
      return p.open > 0 || !shown || !sameLine(p.item, shown);
    });
  }, []);

  /** A line change has its answer: counted, as an add's is, so a cart read that started before it is read again. */
  const endChange = useCallback((id: string) => {
    settledRef.current += 1;
    return changesRef.current.end(id);
  }, []);

  /** A line change landed: show its answer, or only its own line when other lines' answers may have crossed it. */
  const settleChange = useCallback(
    async (id: string, cart: ServerCart, born: number) => {
      const change = endChange(id);
      if (born !== emptiedRef.current.times) {
        await refetchCart().catch(() => {});
        return;
      }
      if (!change.crossed) {
        applyServerCart(cart);
        return;
      }
      showOwnLines(cart, i => i.id === id);
      if (change.allDone) await refetchCart().catch(() => {});
    },
    [applyServerCart, refetchCart, endChange, showOwnLines]
  );

  const removeItem = useCallback(
    async (id: string) => {
      releaseLine(id);
      const tap = changesRef.current.start(id, 0);
      setItems(prev => prev.filter(i => i.id !== id));
      const born = emptiedRef.current.times;
      let cart: ServerCart;
      try {
        const res = await changesRef.current.inTurn(id, tap, () => api.removeCartItem(id));
        if (res === SKIPPED) {
          endChange(id);
          return;
        }
        if (!res.success || !res.data?.cart) {
          throw new Error(res.error?.message || 'Failed to remove item');
        }
        cart = res.data.cart;
      } catch (err) {
        // the line is still in the cart: show it again, even if the re-read below is refused too
        if (!endChange(id).lineWaits)
          setItems(
            changesRef.current.over(withPendingAdds(acceptedRef.current, pendingLinesRef.current))
          );
        await refetchCart().catch(() => {});
        throw err;
      }
      await settleChange(id, cart, born);
    },
    [refetchCart, releaseLine, settleChange, endChange]
  );

  const updateQuantity = useCallback(
    async (id: string, quantity: number) => {
      if (quantity <= 0) {
        await removeItem(id);
        return;
      }
      // STORE-QA-45: remember what the server last accepted so a refused (400) or throttled (429) change
      // can NEVER leave the optimistic number on screen, even when the reconciling refetch is throttled too.
      // Read from a ref, synchronously: capturing it inside the setItems updater ran too late (React runs the updater at
      // render, after a fast 429 had already come back), so nothing was ever restored.
      releaseLine(id);
      const tap = changesRef.current.start(id, quantity);
      setItems(prev => prev.map(i => (i.id === id ? { ...i, quantity } : i)));
      // Only THIS line goes back, to the number of the last cart the server accepted, and only when no later tap of it is
      // still on its way: quick taps and other lines already changed on screen must not be put back to a stale number,
      // and a refusal rolls back ONCE (one re-read of the cart).
      const rollback = async () => {
        const change = endChange(id);
        const accepted = acceptedRef.current.find(i => i.id === id);
        if (accepted && !change.lineWaits) {
          setItems(prev =>
            prev.map(i => (i.id === id ? { ...i, quantity: accepted.quantity } : i))
          );
        }
        await refetchCart().catch(() => {});
      };
      const born = emptiedRef.current.times;
      let cart: ServerCart;
      try {
        const res = await changesRef.current.inTurn(id, tap, () =>
          api.updateCartItem(id, quantity)
        );
        if (res === SKIPPED) {
          endChange(id); // a later tap of this line is sent instead, and reports for both
          return;
        }
        if (!res.success || !res.data?.cart) {
          const e = new Error(res.error?.message || 'Failed to update item') as Error & {
            code?: string;
          };
          e.code = res.error?.code;
          throw e;
        }
        cart = res.data.cart;
      } catch (err) {
        await rollback();
        throw err;
      }
      await settleChange(id, cart, born);
    },
    [refetchCart, removeItem, releaseLine, settleChange, endChange]
  );

  // A bundle is never expanded into `cart_items` — it lives in its own
  // `CartBundle` row (see cart.service.ts). `api.addBundleToCart`/
  // `removeCartBundle` call `/public/cart/bundles[/:id]` (public.routes.ts)
  // — NOT the store-scoped `/stores/:storeId/cart/bundles[/:id]` Task 5
  // originally shipped, which `restrictPlatformOnlyOrigins` blocks for
  // every non-platform origin (i.e. every real merchant storefront) in
  // production. See public.routes.ts's comment on those two routes for the
  // full story.
  const addBundleNow = async (
    bundleId: string,
    quantity: number = 1,
    pixel?: { name: string; price: number }
  ): Promise<boolean> => {
    if (!hasStore) return false;
    const had = bundles.reduce((sum, b) => (b.bundleId === bundleId ? sum + b.quantity : sum), 0);
    const label = { en: 'The bundle', ar: 'الباقة' };
    const mark: AddMark = {
      id: randomUuid(),
      at: Date.now(),
      want: had + quantity,
      name: label.en,
      nameAr: label.ar,
      bundleId,
    };
    const startKnown = isReady && openAddsRef.current.size === 0;
    beginAdd(mark); // the cart links of open messages wait for a bundle too
    const outcome = await deliverAdd<ServerCart>({
      send: signal => api.addBundleToCart(bundleId, quantity, signal),
      readCart: () => api.getCart(),
      holds: cart => (startKnown ? hasLanded(mark, cart) : 'unsure'),
    });
    endAdd(mark.id, outcome.is === 'landed' ? outcome.cart : null);
    if (outcome.is === 'landed') {
      trackConfirmedBundleAdd({
        bundleId,
        name: pixel?.name ?? bundleId,
        priceMinor: pixel?.price,
        quantity,
      });
      toast.success(
        t('Added to cart', 'اتضاف للسلة'),
        t('Bundle added to your cart', 'الباقة اتضافت لسلتك')
      );
      return true;
    }
    if (outcome.is === 'unsure') {
      showUnsure(t(label.en, label.ar));
      return false;
    }
    // See bundle-cart-errors.ts: this route's business-rule refusals
    // arrive as a flat error STRING, not this app's usual
    // `{code,message}` envelope — a customer must never see the generic
    // fallback copy for a condition (`bundle_not_purchasable` /
    // `insufficient_stock`) the API named precisely.
    const { title, message } = bundleCartErrorCopy(classifyBundleCartError(outcome.error), t);
    toast.error(title, message);
    return false;
  };
  const addBundleRef = useRef(addBundleNow);
  addBundleRef.current = addBundleNow;
  const addBundle = useCallback(
    (bundleId: string, quantity?: number, pixel?: { name: string; price: number }) =>
      addBundleRef.current(bundleId, quantity, pixel),
    []
  );

  const removeBundle = useCallback(
    async (id: string): Promise<void> => {
      let gone: CartBundle | undefined;
      setBundles(prev => {
        gone = prev.find(b => b.id === id);
        return prev.filter(b => b.id !== id);
      });
      if (!hasStore || !store?.id) return;
      changesRef.current.begin('bundle');
      const born = emptiedRef.current.times;
      let cart: ServerCart;
      try {
        const res = await api.removeCartBundle(id);
        if (!res.success || !res.data?.cart) {
          throw new Error(res.error?.message || 'Failed to remove bundle');
        }
        cart = res.data.cart;
      } catch (err) {
        settledRef.current += 1;
        changesRef.current.done('bundle');
        // Not removed as far as we know: show it again before the re-read, which may fail too. A line the server still has
        // must never be off the screen (row 4032): the order is placed from the server's cart.
        if (born === emptiedRef.current.times)
          setBundles(prev => (!gone || prev.some(b => b.id === id) ? prev : [...prev, gone]));
        await refetchCart().catch(() => {});
        throw err;
      }
      settledRef.current += 1;
      const write = changesRef.current.done('bundle');
      if (born !== emptiedRef.current.times) await refetchCart().catch(() => {});
      else if (!write.crossed) applyServerCart(cart);
      else if (write.allDone) await refetchCart().catch(() => {});
    },
    [hasStore, store, refetchCart, applyServerCart]
  );

  const clearCart = useCallback(async () => {
    acceptedRef.current = [];
    pendingLinesRef.current = [];
    changesRef.current.clear();
    setItems([]);
    setBundles([]);
    emptiedRef.current.times += 1;
    settledRef.current += 1; // a read under way is older than this
    readsRef.current.shown = readsRef.current.started;
    // The browser's copy goes at once, and the start-up must not send it back: after a payment the success page empties the
    // cart while that copy still holds the bought lines.
    migratedRef.current = true;
    try {
      localStorage.removeItem(cartStorageKey);
      localStorage.removeItem(bundlesStorageKeyFor(cartStorageKey));
    } catch {
      // Storage disabled: nothing was kept.
    }
    try {
      const migrating = migratingRef.current;
      migratingRef.current = null;
      const sent = migrating ? migrating.then(() => api.clearCart()) : api.clearCart();
      const sending = sent.then(
        () => {},
        () => {}
      );
      emptiedRef.current.sending = sending;
      void sending.then(() => {
        if (emptiedRef.current.sending === sending) emptiedRef.current.sending = null;
      });
      const res = await sent;
      if (!res.success) {
        await refetchCart();
      }
    } catch {
      await refetchCart().catch(() => {});
    }
  }, [refetchCart, cartStorageKey]);

  // Every mutation already writes through to the server, so this is just a
  // refetch to pick up any server-side reconciliation on login (e.g. a
  // customer-owned cart from a previous session).
  const syncCartToBackend = useCallback(async () => {
    await refetchCart().catch(() => {});
  }, [refetchCart]);

  const priceChanged = items.some(item => item.priceChanged === true);
  const acknowledgePrices = useCallback(async () => {
    if (!hasStore) return;
    const res = await api.acknowledgePrices();
    if (!res.success) {
      toast.error(t('Unable to continue', 'مقدرناش نكمّل'), t('Please try again.', 'جرّب تاني.'));
    }
    await refetchCart().catch(() => {});
  }, [hasStore, refetchCart, toast, t]);

  const { itemCount, total } = cartTotals(items, bundles);

  return (
    <CartContext.Provider
      value={{
        items,
        bundles,
        isReady,
        addItem,
        removeItem,
        updateQuantity,
        addBundle,
        removeBundle,
        clearCart,
        syncCartToBackend,
        refetchCart,
        priceChanged,
        acknowledgePrices,
        itemCount,
        total,
      }}
    >
      {children}
    </CartContext.Provider>
  );
}

export function useCart() {
  const context = useContext(CartContext);
  if (context === undefined) {
    throw new Error('useCart must be used within a CartProvider');
  }
  return context;
}
