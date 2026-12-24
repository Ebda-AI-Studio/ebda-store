'use client';

import { Fragment, ReactNode, useLayoutEffect } from 'react';
import { resolveStoreTimeZone } from '@ebda/shared';
import { useStore } from '../contexts/StoreContext';
import { useCurrentStore } from '../hooks/useCurrentStore';
import { setStoreTimeZone } from '../lib/store-time';

/**
 * Puts the store pages on the store's clock. The zone comes from the signed-in user's own store list (owner and staff), else
 * from the store itself (a super admin whose list page lacks it). The pages are keyed on the zone: one that fetched or
 * formatted before it was known is mounted again. Leaving the store goes back to Cairo.
 */
export function StoreClock({ storeId, children }: { storeId: string; children: ReactNode }) {
  const { stores, isLoading } = useStore();
  const listed = stores.find(s => s.id === storeId)?.timezone;
  const { store } = useCurrentStore(!listed && !isLoading ? storeId : null);
  const zone = resolveStoreTimeZone(listed ?? store?.timezone);
  setStoreTimeZone(zone);

  // A LAYOUT effect: its reset-then-set on a zone change finishes before the re-mounted pages run their own effects, so
  // their first fetch already uses the new day bounds.
  useLayoutEffect(() => {
    setStoreTimeZone(zone);
    return () => setStoreTimeZone(null);
  }, [zone]);

  return <Fragment key={zone}>{children}</Fragment>;
}
