'use client';

import { useEffect, useState } from 'react';
import {
  buildOrderStatusMessage,
  resolveDefaultLanguage,
  waMeLink,
  type WaMeLocale,
} from '@ebda/shared';
import { useCurrentStore } from '@/hooks/useCurrentStore';
import { apiGet } from '@/lib/api';
import type { OrderDetail } from './types';

/** The shopper's private status link per order, kept for the page's life so the two cards ask once. null = none. */
const linkCache = new Map<string, Promise<string | null>>();
function statusLinkFor(storeId: string, orderId: string): Promise<string | null> {
  const key = `${storeId}:${orderId}`;
  let hit = linkCache.get(key);
  if (!hit) {
    hit = apiGet<{ url: string | null }>(`/api/v1/stores/${storeId}/orders/${orderId}/status-link`)
      .then(r => r.data?.url ?? null)
      .catch(() => null);
    // a failed read must not stick: the next try asks again
    void hit.then(v => {
      if (v === null) linkCache.delete(key);
    });
    linkCache.set(key, hit);
  }
  return hit;
}

/**
 * Merchant-initiated `wa.me` link to the customer's phone, prefilled with an
 * order-status text in the order's / store's language. `null` when the phone
 * is missing or not an Egyptian mobile (the button is then hidden). Free tier:
 * opens WhatsApp for the merchant to press send — no API call.
 */
export function useMessageCustomerHref(
  order: Pick<OrderDetail, 'id' | 'storeId' | 'orderNumber' | 'status'> & {
    locale?: string | null;
  },
  phone: string,
  customerName?: string
): string | null {
  const { store } = useCurrentStore(order.storeId);
  const raw =
    order.locale ?? (store?.settings as { defaultLanguage?: string } | null)?.defaultLanguage;
  const locale: WaMeLocale = resolveDefaultLanguage(raw);
  // The message carries the shopper's private status link, so an order placed without an email can still be followed.
  const [statusUrl, setStatusUrl] = useState<string | null>(null);
  const usable = waMeLink(phone, 'x') !== null;
  useEffect(() => {
    if (!usable) return;
    let alive = true;
    void statusLinkFor(order.storeId, order.id).then(u => alive && setStatusUrl(u));
    return () => {
      alive = false;
    };
  }, [usable, order.storeId, order.id]);
  return waMeLink(
    phone,
    buildOrderStatusMessage({
      locale,
      orderNumber: order.orderNumber,
      status: order.status,
      customerName,
      storeName: locale === 'ar' && store?.nameAr ? store.nameAr : store?.name,
      statusUrl,
    })
  );
}
