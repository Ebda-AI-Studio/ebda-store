'use client';

import { useCallback, useEffect, useState } from 'react';
import { apiGet } from '../../../../lib/api';

/**
 * `null` while loading, `'error'` when that one count could not be read (never shown as zero), `'off'` when the API
 * refused it (402/403: not in this shop's plan, or not this user's to see).
 */
export type NeedCount = number | null | 'error' | 'off';

const unread = (error: { status?: number }): NeedCount =>
  error.status === 402 || error.status === 403 ? 'off' : 'error';

export interface NeedsAction {
  newOrders: NeedCount;
  lowStock: NeedCount;
  pendingReturns: NeedCount;
  pendingReviews: NeedCount;
  /** 1 when the store has no SEO title/description in any language (STORE-QA-29), else 0. */
  seoMissing: NeedCount;
}

/** "Running low" = this many pieces or fewer. The tile asks for it and says it, so the two cannot differ. */
export const LOW_STOCK_LIMIT = 10;

const LOADING: NeedsAction = {
  newOrders: null,
  lowStock: null,
  pendingReturns: null,
  pendingReviews: null,
  seoMissing: null,
};

/**
 * The five counts behind the dashboard's "محتاج تصرّف" row (UX:D-2), each from an endpoint that already exists
 * (orders list meta, low-stock analytics, returns stats, reviews admin list). A plan that does not include
 * returns / reviews answers 402/403: that count is `'off'` and its tile is hidden, never "0".
 */
export function useNeedsAction(storeId: string): { counts: NeedsAction; reload: () => void } {
  const [counts, setCounts] = useState<NeedsAction>(LOADING);
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick(t => t + 1), []);

  useEffect(() => {
    let cancelled = false;
    const base = `/api/v1/stores/${storeId}`;
    const set = (key: keyof NeedsAction) => (value: NeedCount) => {
      if (!cancelled) setCounts(prev => ({ ...prev, [key]: value }));
    };
    setCounts(LOADING);

    void apiGet<{ meta?: { total?: number }; pagination?: { total?: number } }>(
      `${base}/orders?status=pending&limit=1`
    ).then(({ data, error }) =>
      set('newOrders')(error ? unread(error) : (data?.meta?.total ?? data?.pagination?.total ?? 0))
    );
    // `products` is cut at 20, `total` counts them all.
    void apiGet<{ products?: unknown[]; total?: number }>(
      `${base}/analytics/low-stock?threshold=${LOW_STOCK_LIMIT}`
    ).then(({ data, error }) =>
      set('lowStock')(error ? unread(error) : (data?.total ?? data?.products?.length ?? 0))
    );
    void apiGet<{ stats?: { pending?: number } }>(`${base}/returns/admin/stats`).then(
      ({ data, error }) =>
        set('pendingReturns')(error ? unread(error) : (data?.stats?.pending ?? 0))
    );
    void apiGet<{ meta?: { total?: number } }>(`${base}/reviews/admin?status=pending&limit=1`).then(
      ({ data, error }) => set('pendingReviews')(error ? unread(error) : (data?.meta?.total ?? 0))
    );
    // The route answers the fields flat; the SEO page accepts a `seo` wrapper too, so both are read.
    type Seo = {
      metaTitle?: string | null;
      metaTitleAr?: string | null;
      metaDescription?: string | null;
      metaDescriptionAr?: string | null;
    };
    void apiGet<Seo & { seo?: Seo }>(`${base}/seo`).then(({ data, error }) => {
      if (error) return set('seoMissing')(unread(error));
      const seo = data?.seo ?? data;
      if (!seo) return set('seoMissing')('error');
      const empty =
        !seo.metaTitle && !seo.metaTitleAr && !seo.metaDescription && !seo.metaDescriptionAr;
      set('seoMissing')(empty ? 1 : 0);
    });

    return () => {
      cancelled = true;
    };
  }, [storeId, tick]);

  return { counts, reload };
}
