'use client';

/**
 * The signed-in buyer's own price on PRODUCT LIST CARDS. Same rule as the product page panel (B2bPdpPanel): the cached / server-
 * rendered list stays retail, and the buyer's price is painted AFTER mount from `POST /public/pricing/resolve` (private, no-store,
 * resolved inside the request's store only). Every card asks for its product id; the asks of one page are coalesced into ONE request
 * (the endpoint takes at most 50 ids, so larger pages go in chunks of 50). Signed-out visitors make no request at all.
 */
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useOptionalAuth } from '../contexts/AuthContext';
import { buyerPricesByQty } from './b2b-tiers';

const CHUNK = 50; // the endpoint's own cap
const FLUSH_MS = 25;

/** productId -> the buyer's unit price when it is BELOW retail, null = nothing buyer-specific. */
const known = new Map<string, number | null>();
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
  const ids = [...pending];
  pending.clear();
  const gen = generation;
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK);
    try {
      const res = await api.resolvePrices(chunk.map(productId => ({ productId, qty: 1 })));
      if (gen !== generation) return; // signed out meanwhile
      if (!res.success || !res.data) throw new Error('resolve failed');
      const prices = res.data.prices;
      for (const id of chunk) {
        const mine = buyerPricesByQty(
          prices.filter(p => p.productId === id && p.variantId === null)
        );
        known.set(id, mine.get(1) ?? null);
      }
    } catch {
      if (gen !== generation) return;
      // fail-silent: the card keeps its retail price, and asks again later
      for (const id of chunk) failedAt.set(id, Date.now());
    }
  }
  notify();
}

function want(id: string): void {
  const failed = failedAt.get(id);
  if (failed !== undefined && Date.now() - failed < RETRY_AFTER_MS) return;
  if (known.has(id) || pending.has(id)) return;
  pending.add(id);
  timer ??= setTimeout(() => void flush(), FLUSH_MS);
}

/** Forget every buyer price (sign-out: the next session must never see this one's prices). */
// pq-allow(unused-export): a test seam (buyer-card-prices.test.tsx resets the module cache between cases)
export function clearBuyerCardPrices(): void {
  generation += 1; // also drops an answer still in flight
  if (known.size === 0 && pending.size === 0 && failedAt.size === 0) return; // nothing to forget, no re-render storm
  known.clear();
  pending.clear();
  failedAt.clear();
  if (timer) clearTimeout(timer);
  timer = null;
  notify();
}

/** The buyer's own unit price (minor units) for a product with no sizes, or undefined while unknown / not a member price. */
export function useBuyerCardPrice(productId: string, eligible = true): number | undefined {
  const authed = useOptionalAuth()?.isAuthenticated ?? false;
  const [, rerender] = useState(0);
  useEffect(() => {
    const l = () => rerender(n => n + 1);
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  }, []);
  useEffect(() => {
    if (!authed) clearBuyerCardPrices();
    else if (eligible) want(productId);
  }, [authed, eligible, productId]);
  if (!authed || !eligible) return undefined;
  return known.get(productId) ?? undefined;
}
