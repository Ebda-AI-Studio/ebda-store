'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import type { DeliverySummary } from '@/lib/delivery-price';
import { loadCheckoutInfo } from '@/app/checkout/_lib/savedCheckout';

/** The place this browser already gave the checkout: the saved details, else this tab's unfinished form (same order as there). */
export function knownPlace(storeId: string): { governorate: string; area: string } | null {
  let place: { governorate?: unknown; area?: unknown } | null = loadCheckoutInfo(storeId);
  if (!place?.governorate) {
    try {
      place = JSON.parse(window.sessionStorage.getItem(`force-checkout-form-${storeId}`) ?? 'null');
    } catch {
      place = null;
    }
  }
  if (typeof place?.governorate !== 'string' || !place.governorate) return null;
  return {
    governorate: place.governorate,
    area: typeof place.area === 'string' ? place.area : '',
  };
}

// The price line and the dates under it ask the same question at the same time: one request while it runs, never a stored answer.
const running = new Map<string, ReturnType<typeof api.get<DeliverySummary>>>();
function ask(url: string) {
  const open = running.get(url);
  if (open) return open;
  const request = api.get<DeliverySummary>(url).finally(() => running.delete(url));
  running.set(url, request);
  return request;
}

/**
 * What delivery costs for this order total, answered by the server with the checkout's own resolver. Asked after mount: the page
 * is cached for everyone and the shopper's place lives only in this browser. `summary` is null until there is an answer, and after
 * a failed one (`failed`): unknown is never shown as free.
 */
export function useDeliverySummary(
  storeId: string,
  { orderTotal = 0, discount = 0, detail = false, skip = false } = {}
): { summary: DeliverySummary | null; failed: boolean } {
  const [state, setState] = useState<{ summary: DeliverySummary | null; failed: boolean }>({
    summary: null,
    failed: false,
  });

  useEffect(() => {
    if (!storeId || storeId === 'demo' || skip) return;
    let live = true;
    const query = new URLSearchParams({ orderTotal: String(orderTotal) });
    if (discount > 0) query.set('discount', String(discount));
    // The shipping page lists every place, so it does not narrow to the shopper's own.
    const place = detail ? null : knownPlace(storeId);
    if (place) {
      query.set('governorate', place.governorate);
      if (place.area) query.set('area', place.area);
    }
    if (detail) query.set('detail', '1');
    ask(`/stores/public/${storeId}/shipping/summary?${query.toString()}`)
      .then(res => {
        const summary = res.success && res.data?.state ? res.data : null;
        if (live) setState({ summary, failed: summary === null });
      })
      .catch(() => {
        if (live) setState({ summary: null, failed: true });
      });
    return () => {
      live = false;
    };
  }, [storeId, orderTotal, discount, detail, skip]);

  return state;
}
