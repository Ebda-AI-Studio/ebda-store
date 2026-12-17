'use client';

import { useEffect, useState } from 'react';
import { apiGet } from '../lib/api';

interface GoldRatesState {
  settings?: { enabled?: boolean };
  goldProductCount?: number;
}

/** A store sells by gold weight when a gold-priced product exists or the gold-rate switch is on. */
// pq-allow(unused-export): test seam, imported by components/admin-layout/__tests__/hub-gold-tab.test.ts
export function storeSellsGold(state: GoldRatesState | null | undefined): boolean {
  return state?.settings?.enabled === true || (state?.goldProductCount ?? 0) > 0;
}

/**
 * Whether the store sells gold, for the Catalog tab strip («Gold rates» is for gold shops only). `null` until known (or
 * when the read fails): the tab stays hidden then. `enabled` false makes no request.
 */
export function useStoreHasGold(storeId: string | undefined, enabled: boolean): boolean | null {
  const [hasGold, setHasGold] = useState<{ storeId: string; value: boolean } | null>(null);
  useEffect(() => {
    if (!storeId || !enabled) return;
    let live = true;
    void apiGet<GoldRatesState>(`/api/v1/stores/${storeId}/gold-rates`).then(({ data }) => {
      if (live && data) setHasGold({ storeId, value: storeSellsGold(data) });
    });
    return () => {
      live = false;
    };
  }, [storeId, enabled]);
  return hasGold && hasGold.storeId === storeId ? hasGold.value : null;
}
