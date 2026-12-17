'use client';

/**
 * The signed-in buyer's own price on PRODUCT LIST CARDS. Same rule as the product page panel (B2bPdpPanel): the cached / server-
 * rendered list stays retail, and the buyer's price is painted AFTER mount from `POST /public/pricing/resolve` (private, no-store,
 * resolved inside the request's store only). Every card asks for ONE line (its product, or its cheapest size); the asks of one page are
 * coalesced into ONE request (the endpoint takes at most 50 lines, so larger pages go in chunks of 50). Signed-out visitors make no request at all.
 */
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useOptionalAuth } from '../contexts/AuthContext';
import { onIdentityChange } from './identity-change';
import { useStore } from '../contexts/StoreContext';
import { buyerPricesByQty } from './b2b-tiers';

const CHUNK = 50; // the endpoint's own cap
const FLUSH_MS = 25;

/**
 * `<buyer id>|<store id>|<product id>~<size id or nothing>` -> the buyer's unit price when it is BELOW retail, null = nothing
 * buyer-specific. The key carries WHO and WHERE: this map lives as long as the tab, so a price must never be found by product id
 * alone (a second buyer signing in on the same tab would read the first one's private prices).
 */
const known = new Map<string, number | null>();
const SEP = '|';
const SIZE = '~';
const keyOf = (scope: string, line: string) => `${scope}${SEP}${line}`;
const lineInKey = (key: string) => key.slice(key.lastIndexOf(SEP) + 1);
const lineOf = (productId: string, variantId: string | null) =>
  `${productId}${SIZE}${variantId ?? ''}`;
const parseLine = (line: string) => {
  const [productId, variantId] = line.split(SIZE);
  return { productId, variantId: variantId || null };
};
const pending = new Set<string>();
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | null = null;

const notify = () => listeners.forEach(l => l());

/** Bumped on sign-out: an answer that arrives for an earlier session is dropped, never shown to the next one. */
let generation = 0;
/** A failed ask is not remembered as "no buyer price" (that would hide a real one for the whole session): it is retried after this. */
const RETRY_AFTER_MS = 30_000;
const failedAt = new Map<string, number>();

async function flush(): Promise<void> {
  timer = null;
  const keys = [...pending];
  pending.clear();
  const gen = generation;
  for (let i = 0; i < keys.length; i += CHUNK) {
    const chunk = keys.slice(i, i + CHUNK);
    try {
      const res = await api.resolvePrices(
        chunk.map(k => {
          const { productId, variantId } = parseLine(lineInKey(k));
          return { productId, ...(variantId ? { variantId } : {}), qty: 1 };
        })
      );
      if (gen !== generation) return; // identity changed meanwhile
      if (!res.success || !res.data) throw new Error('resolve failed');
      const prices = res.data.prices;
      for (const k of chunk) {
        const { productId, variantId } = parseLine(lineInKey(k));
        const mine = buyerPricesByQty(
          prices.filter(p => p.productId === productId && p.variantId === variantId)
        );
        known.set(k, mine.get(1) ?? null);
      }
    } catch {
      if (gen !== generation) return;
      // fail-silent: the card keeps its retail price, and asks again later
      for (const k of chunk) failedAt.set(k, Date.now());
    }
  }
  notify();
}

function want(key: string): void {
  const failed = failedAt.get(key);
  if (failed !== undefined && Date.now() - failed < RETRY_AFTER_MS) return;
  if (known.has(key) || pending.has(key)) return;
  pending.add(key);
  timer ??= setTimeout(() => void flush(), FLUSH_MS);
}

/**
 * Forget every buyer price: called on EVERY identity change (AuthProvider: sign-in, sign-out, another buyer, another store),
 * not only by a mounted card, so a sign-out with no card on screen still empties it.
 */
// pq-allow(unused-export): a test seam (buyer-card-prices.test.tsx resets the module cache between cases)
export function clearBuyerCardPrices(): void {
  generation += 1; // also drops an answer still in flight
  known.clear();
  pending.clear();
  failedAt.clear();
  if (timer) clearTimeout(timer);
  timer = null;
  // ALWAYS told, even with nothing cached: a card that already asked (its ask was just forgotten with `pending`) must ask again.
  // Child effects run before the AuthProvider's, so on a hard load the cards ask first and this clears their ask; they re-ask
  // because `generation` is in their effect deps and this wakes them.
  notify();
}

/** What a card knows about its product. `variants` = the ACTIVE sizes, as every list payload sends them. */
interface BuyerPricedProduct {
  id: string;
  price: number;
  variants?: ReadonlyArray<{ id?: string; price?: number | null }> | null;
}

/**
 * The ONE line whose price stands for the product on a card: its cheapest size (the same one the retail "From" price shows), or the
 * product itself when it has no sizes or that size sells at the product's price. One line is enough: a single unit never reaches a
 * price break (minimum 2) and a group percentage keeps the order of the sizes, so the cheapest size stays the buyer's cheapest.
 * Null = cannot be asked (a size without an id), the card stays retail.
 */
function askFor(product: BuyerPricedProduct): string | null {
  let cheapest: { id?: string; price?: number | null } | undefined;
  for (const v of product.variants ?? [])
    if (!cheapest || (v.price ?? product.price) < (cheapest.price ?? product.price)) cheapest = v;
  if (typeof cheapest?.price !== 'number') return lineOf(product.id, null);
  return cheapest.id ? lineOf(product.id, cheapest.id) : null;
}

/**
 * The buyer's own unit price (minor units) of one card: its "from" price, or the price of `selected` once the shopper picked a size.
 * Undefined while unknown / not a member price.
 */
export function useBuyerCardPrice(
  product: BuyerPricedProduct,
  selected?: { id: string; price?: number | null } | null
): number | undefined {
  return useBuyerCardPrices([selected ? { ...product, variants: [selected] } : product]).get(
    product.id
  );
}

// Every identity change in the AuthProvider empties the cache (registered here, so AuthContext never imports this file).
onIdentityChange(clearBuyerCardPrices);

/**
 * The same as `useBuyerCardPrice` for a whole list at once (a carousel, a look, a routine): one hook call, so a section can price
 * its rows AND its total from the buyer's prices.
 */
export function useBuyerCardPrices(
  products: ReadonlyArray<BuyerPricedProduct>
): ReadonlyMap<string, number> {
  const auth = useOptionalAuth();
  const { store } = useStore();
  // Who is asking and where: the whole cache is read and written under this, never under the product id alone.
  const scope = auth?.isAuthenticated && auth.user?.id ? `${auth.user.id}${SEP}${store.id}` : null;
  const [, rerender] = useState(0);
  useEffect(() => {
    const l = () => rerender(n => n + 1);
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  }, []);
  const key = products
    .map(askFor)
    .filter(line => line !== null)
    .join(',');
  const lines = key ? key.split(',') : [];
  // The cache generation is a dep: a clear (identity change) empties the asks of every mounted card, so each one asks again.
  const epoch = generation;
  useEffect(() => {
    if (scope) for (const line of key ? key.split(',') : []) want(keyOf(scope, line));
  }, [scope, key, epoch]);
  const out = new Map<string, number>();
  if (!scope) return out;
  for (const line of lines) {
    const v = known.get(keyOf(scope, line));
    if (v !== undefined && v !== null) out.set(parseLine(line).productId, v);
  }
  return out;
}
