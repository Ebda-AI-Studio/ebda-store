'use client';

import Link from 'next/link';
import { Button } from '@/components/ui/Button';
import { useT } from '@/i18n/useT';
import { LOW_STOCK_LIMIT, useNeedsAction, type NeedCount } from '../_hooks/useNeedsAction';
import { useAttention } from '../../../../hooks/useAttention';
import { useLocale } from 'next-intl';
import { useFeatures } from '../../../../hooks/useFeatures';

interface Tile {
  key: string;
  label: string;
  href: string;
  count: NeedCount;
}

/**
 * "محتاج تصرّف": the first thing on the dashboard (UX:D-2). One tile per job waiting on the merchant. A tile with
 * nothing waiting is not shown; if every count failed there is one error tile with a retry (UX:D-3), never a row
 * of zeros. A count that is still loading renders a placeholder of the same size so the page does not jump.
 */
export function NeedsAction({ storeId }: { storeId: string }) {
  const t = useT('stores.dashboard.needsAction');
  const { counts, reload } = useNeedsAction(storeId);
  // Money + setup blockers (failed payments, unconfirmed InstaPay, billing due, domain DNS...): the same
  // feed as the Settings badges and the bell, so there is one source and no duplicated rules.
  const lang: 'ar' | 'en' = useLocale() === 'ar' ? 'ar' : 'en';
  const attention = useAttention(storeId);
  const base = `/stores/${storeId}`;
  // Reading SEO is open to every plan, saving it needs `seo`: without it the tile would be a job nobody can finish.
  const features = useFeatures();
  // A plan that could not be read offers no SEO job either: `isEnabled` then answers yes to everything.
  const seoCount = features.isLoading
    ? null
    : !features.loadFailed && features.isEnabled('seo')
      ? counts.seoMissing
      : 'off';

  const tiles: Tile[] = [
    {
      key: 'orders',
      label: t('orders'),
      href: `${base}/orders?status=pending`,
      count: counts.newOrders,
    },
    {
      key: 'stock',
      label: t('lowStockUpTo', { limit: LOW_STOCK_LIMIT }),
      href: `${base}/stock/inventory`,
      count: counts.lowStock,
    },
    { key: 'returns', label: t('returns'), href: `${base}/returns`, count: counts.pendingReturns },
    { key: 'reviews', label: t('reviews'), href: `${base}/reviews`, count: counts.pendingReviews },
    { key: 'seo', label: t('seoMissing'), href: `${base}/seo`, count: seoCount },
  ];

  // The attention feed is one more read: until it has arrived, nothing here may say "all clear".
  const loading = tiles.some(x => x.count === null) || (!attention.loaded && !attention.failed);
  const retry = () => {
    reload();
    attention.refresh();
  };
  // 'off' tiles belong to a feature this shop's plan does not include: hidden. 'error' tiles could not be read and say
  // so. Every read the plan does include failing means a real outage: one box, not a row of them.
  const failed = tiles.filter(x => x.count === 'error');
  const allFailed = failed.length > 0 && tiles.every(x => x.count === 'error' || x.count === 'off');
  const open = tiles.filter(x => typeof x.count === 'number' && x.count > 0);
  const blockers = attention.items.filter(i => i.severity === 'action');
  const unknown = failed.length > 0 || attention.failed;
  // Every read refused and the feed has nothing: there is nothing to report on, and "all clear" would be a claim.
  const nothingToSee = !loading && !unknown && tiles.every(x => x.count === 'off');
  if (nothingToSee && blockers.length === 0) return null;

  if (allFailed) {
    return (
      <section
        aria-label={t('title')}
        className="mb-6 rounded-md border border-destructive/30 bg-destructive/5 p-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3" role="alert">
          <p className="text-sm text-destructive-ink">{t('loadFailed')}</p>
          <Button variant="outline" size="sm" onClick={retry}>
            {t('retry')}
          </Button>
        </div>
      </section>
    );
  }

  return (
    <section aria-label={t('title')} className="mb-6">
      <h2 className="mb-3 font-semibold text-foreground">{t('title')}</h2>
      {loading && open.length === 0 && blockers.length === 0 && !unknown ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" aria-busy="true">
          {[0, 1, 2, 3].map(i => (
            <div key={i} className="force-skeleton h-20 rounded-md" />
          ))}
        </div>
      ) : open.length === 0 && blockers.length === 0 && !unknown ? (
        <p className="rounded-md border bg-card p-4 text-sm text-muted-foreground">
          {t('allClear')}
        </p>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {open.map(tile => (
            <Link
              data-ui="tile"
              key={tile.key}
              href={tile.href}
              className="flex min-h-20 flex-col justify-center rounded-md border border-primary/30 bg-card p-4 shadow-sm transition hover:border-primary hover:shadow-md"
            >
              {tile.key !== 'seo' && (
                <span className="text-3xl font-bold text-foreground">{tile.count as number}</span>
              )}
              <span className="mt-1 text-sm text-muted-foreground">{tile.label}</span>
            </Link>
          ))}
          {blockers.map(i => (
            <Link
              data-ui="tile"
              key={i.id}
              href={`${base}/${i.section}`}
              data-testid={`needs-action-${i.id}`}
              className="flex min-h-20 flex-col justify-center rounded-lg border border-warning/50 bg-warning/10 p-4 shadow-sm transition hover:border-warning hover:shadow-md"
            >
              {typeof i.count === 'number' && (
                <span className="text-3xl font-bold text-foreground">{i.count}</span>
              )}
              <span className="mt-1 text-sm font-medium text-foreground">{i.title[lang]}</span>
            </Link>
          ))}
          {/* One box whatever failed: a tile's own label would claim something is waiting. */}
          {unknown && (
            <div
              role="status"
              data-testid="needs-action-failed"
              className="flex min-h-20 flex-col items-start justify-center gap-1 rounded-md border border-destructive/30 bg-destructive/5 p-4"
            >
              <span className="text-sm text-destructive-ink">{t('loadFailed')}</span>
              <Button variant="outline" size="sm" className="min-h-11" onClick={retry}>
                {t('retry')}
              </Button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
