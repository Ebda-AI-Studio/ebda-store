'use client';

import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';

/** The preview payload's promotion, exactly as the route sends it (tests/unit/promotion-preview-route.test.ts pins
 *  these five fields; this type is the client half of that same shape). */
// pq-allow(unused-export): client half of the preview shape, imported by AutoPromotionLine.test.tsx.
export type AutoPromotionPreview = {
  id: string;
  discount: number;
  /** The merchant's own name for the offer, so the storefront names it instead of inventing a label. */
  name: string | null;
  nameAr: string | null;
  /** True for a buy-one-get-one: it can be named before the shopper reaches the quantity that frees a unit. */
  buyOneGetOneFree: boolean;
};

type PreviewLine = { productId: string; quantity: number };

/**
 * Automatic promotion preview for a set of lines: the SERVER evaluates it
 * (POST /stores/public/:id/promotions/preview, the same resolver order
 * creation uses). The storefront never carries category ids, so this is never
 * recomputed client-side; `discount` is minor units straight from the API.
 * Used by the PDP, the cart and checkout so all three show the same offer.
 */
export function useAutoPromotionPreview(
  storeId: string | undefined,
  lines: readonly PreviewLine[],
  who: { phone?: string; email?: string } = {},
  /** PDP / cart: their own rate bucket, so browsing never spends checkout's. A 429 just hides the hint. */
  browse = false
): AutoPromotionPreview | null {
  const [promotion, setPromotion] = useState<AutoPromotionPreview | null>(null);
  // The last signature actually sent: an unrelated re-render does not refire.
  const sentRef = useRef('');
  const { phone, email } = who;
  const linesKey = JSON.stringify(lines.map(l => [l.productId, l.quantity]));

  useEffect(() => {
    const items = (JSON.parse(linesKey) as [string, number][]).map(([productId, quantity]) => ({
      productId,
      quantity,
    }));
    if (!storeId || items.length === 0) {
      setPromotion(null);
      sentRef.current = '';
      return;
    }
    const signature = JSON.stringify({ storeId, items, phone, email });
    if (signature === sentRef.current) return;
    // Debounced: the endpoint is rate-limited (20/min/IP).
    const timeoutId = setTimeout(() => {
      sentRef.current = signature;
      api
        .post<{ promotion: AutoPromotionPreview | null }>(
          `/stores/public/${storeId}/promotions/${browse ? 'preview-browse' : 'preview'}`,
          {
            items,
            phone,
            email,
          }
        )
        .then(r => setPromotion(r.success ? (r.data?.promotion ?? null) : null))
        .catch(() => setPromotion(null));
    }, 400);
    return () => clearTimeout(timeoutId);
  }, [storeId, linesKey, phone, email, browse]);

  return promotion;
}
