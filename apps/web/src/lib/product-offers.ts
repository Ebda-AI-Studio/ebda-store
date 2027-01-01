'use client';

/**
 * Card offers for a listing page: ONE request per page, shared by every card on it.
 *
 * The card names the offer the product page tells the shopper about: for a buy-one-get-one both say the offer's name,
 * for a discounting offer the card names it while the product page shows the amount off. Nothing here is money.
 *
 * Cards register the product they are painting and the store batches the ids that render in the same commit into a
 * single request (the endpoint answers the whole grid from one promotions query). Results are cached per page load, so
 * a product that appears twice on the page (grid and carousel) is asked about once. A failed request just means no
 * offer line: the card never blocks on it, and nothing here is money (checkout recomputes the discount).
 */
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';

export type CardOffer = {
  name: string | null;
  nameAr: string | null;
  buyOneGetOneFree: boolean;
};

type Subscriber = (offer: CardOffer | null) => void;

/** `${storeId}:${productId}` → the offer the card should name (null = none). Cleared per page load. */
const cache = new Map<string, CardOffer | null>();
const subscribers = new Map<string, Set<Subscriber>>();
const queued = new Map<string, Set<string>>();
/** How long the page's cards get to register before the single request goes out. */
const BATCH_MS = 50;
/**
 * The route's own cap (CARD_OFFER_MAX_PRODUCTS on the API, 120). A page whose grid sums past it costs one more
 * request, never the whole page's badges: without chunking the route answered 400 and the catch wiped every offer.
 */
// pq-allow(unused-export): imported by product-offers.test.ts, which pins the batching contract.
export const MAX_IDS_PER_REQUEST = 120;
let timer: ReturnType<typeof setTimeout> | null = null;

export function useProductOffer(
  storeId: string | undefined,
  productId: string | undefined
): CardOffer | null {
  const key = storeId && productId ? `${storeId}:${productId}` : null;
  const [offer, setOffer] = useState<CardOffer | null>(() =>
    key ? (cache.get(key) ?? null) : null
  );

  useEffect(() => {
    if (!storeId || !productId || storeId === 'demo') {
      setOffer(null);
      return;
    }
    const k = `${storeId}:${productId}`;
    if (cache.has(k)) {
      setOffer(cache.get(k) ?? null);
      return;
    }
    const listener: Subscriber = next => setOffer(next);
    let set = subscribers.get(k);
    if (!set) {
      set = new Set();
      subscribers.set(k, set);
    }
    set.add(listener);
    queue(storeId, productId);
    return () => {
      subscribers.get(k)?.delete(listener);
    };
  }, [storeId, productId]);

  return offer;
}

function queue(storeId: string, productId: string) {
  let ids = queued.get(storeId);
  if (!ids) {
    ids = new Set();
    queued.set(storeId, ids);
  }
  ids.add(productId);
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    void flush();
  }, BATCH_MS);
}

async function flush() {
  const batches = [...queued.entries()].map(([storeId, ids]) => [storeId, [...ids]] as const);
  queued.clear();
  await Promise.all(
    batches.map(async ([storeId, ids]) => {
      const offers = await fetchCardOffers(storeId, ids);
      for (const id of ids) {
        const k = `${storeId}:${id}`;
        const next = offers[id] ?? null;
        cache.set(k, next);
        subscribers.get(k)?.forEach(listener => listener(next));
        subscribers.delete(k);
      }
    })
  );
}

/**
 * The page's ids, deduped and cut to the route's cap: a product rendered twice on the page (a grid and a carousel)
 * is asked about once, and a page with more products than the cap costs another request instead of a 400 that used to
 * wipe every badge on the page.
 */
// pq-allow(unused-export): imported by product-offers.test.ts, which pins the batching contract.
export function chunkIds(ids: readonly string[]): string[][] {
  const unique = [...new Set(ids)];
  const chunks: string[][] = [];
  for (let start = 0; start < unique.length; start += MAX_IDS_PER_REQUEST)
    chunks.push(unique.slice(start, start + MAX_IDS_PER_REQUEST));
  return chunks;
}

/** One POST per chunk; a chunk that fails leaves its own products without a line, never the rest of the page. */
// pq-allow(unused-export): imported by product-offers.test.ts, which pins the batching contract.
export async function fetchCardOffers(
  storeId: string,
  ids: readonly string[]
): Promise<Record<string, CardOffer>> {
  const offers: Record<string, CardOffer> = {};
  for (const chunk of chunkIds(ids)) {
    try {
      const res = await api.post<{ offers: Record<string, CardOffer> }>(
        `/stores/public/${storeId}/promotions/card-offers`,
        { productIds: chunk }
      );
      if (res.success && res.data?.offers) Object.assign(offers, res.data.offers);
    } catch {
      // A failed chunk costs its own products their line; the other chunks still land.
    }
  }
  return offers;
}
