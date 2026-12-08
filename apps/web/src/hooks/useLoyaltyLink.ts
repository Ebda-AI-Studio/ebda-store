'use client';

import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { useAuth } from '../contexts/AuthContext';
import { useFeatures } from '../contexts/FeatureContext';
import { useStore } from '../contexts/StoreContext';

// The account menu and the dashboard ask at the same time: one request while it runs, never a stored answer.
const running = new Map<string, Promise<boolean>>();
function hasPointsLeft(storeId: string, customerId: string): Promise<boolean> {
  const key = `${storeId}:${customerId}`;
  const open = running.get(key);
  if (open) return open;
  const request = api
    .get<{ points: { points: number } | null }>(`/public/${storeId}/loyalty/my-points`)
    .then(
      res => res.success && (res.data?.points?.points ?? 0) > 0,
      () => false
    )
    .finally(() => running.delete(key));
  running.set(key, request);
  return request;
}

/**
 * Whether the account shows its link to the points page. `on`: the programme runs. `points-left`: the shop switched it off, but this
 * shopper still has points, and the page keeps showing them. Only such a shop is asked.
 */
export function useLoyaltyLink(): 'on' | 'points-left' | null {
  const { isAuthenticated, user } = useAuth();
  const { isEnabled } = useFeatures();
  const { store } = useStore();
  const on = isEnabled('loyalty');
  const customerId =
    !on && isEnabled('loyalty.switched_off') && isAuthenticated ? user?.id : undefined;
  const [pointsLeft, setPointsLeft] = useState(false);

  useEffect(() => {
    setPointsLeft(false);
    if (!customerId) return;
    let live = true;
    void hasPointsLeft(store.id, customerId).then(left => {
      if (live) setPointsLeft(left);
    });
    return () => {
      live = false;
    };
  }, [store.id, customerId]);

  if (on) return 'on';
  return pointsLeft ? 'points-left' : null;
}
