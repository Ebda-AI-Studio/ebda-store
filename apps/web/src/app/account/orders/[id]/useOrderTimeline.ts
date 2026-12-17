'use client';

import { useCallback, useState } from 'react';
import { api } from '@/lib/api';
import { shopperTimelineLabel } from '@/lib/shopper-order-status';

export interface ShopperTimelineRow {
  at: string;
  source: string;
  kind: string;
  label: string;
  fromStatus?: string;
  toStatus?: string;
  details?: string;
  location?: string;
}

/**
 * The shopper's order timeline (collapsible, loaded on first open). A load that FAILED (a refused request, a network failure) is
 * said so and is NOT marked loaded: closing and opening the panel asks again. It used to be marked loaded in `finally`, so one
 * failed request left "No timeline events yet" for good. Only rows the page has words for are kept; an unknown event is left out,
 * never printed as its raw name.
 */
export function useOrderTimeline(order: { id: string; storeId: string } | null, language: string) {
  const [expanded, setExpanded] = useState(false);
  const [rows, setRows] = useState<ShopperTimelineRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [fetched, setFetched] = useState(false);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    if (fetched || !order) return;
    setLoading(true);
    try {
      const result = await api.getOrderTimeline(order.storeId, order.id);
      if (result.success && result.data) {
        setRows(
          (result.data.timeline ?? []).flatMap(row => {
            const label = shopperTimelineLabel(row.kind, row.source, language === 'ar');
            return label ? [{ ...row, label }] : [];
          })
        );
        setFailed(false);
        setFetched(true);
      } else {
        setFailed(true);
      }
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, [order, fetched, language]);

  const toggle = useCallback(() => {
    setExpanded(v => {
      if (!v) void load();
      return !v;
    });
  }, [load]);

  return { expanded, rows, loading, failed, toggle };
}
