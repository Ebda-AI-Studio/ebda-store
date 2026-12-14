'use client';

import { useEffect, useState } from 'react';
import { useLocale } from 'next-intl';
import { Button } from '@/components/ui/Button';
import { useT } from '@/i18n/useT';
import { apiGet } from '@/lib/api';
import { formatPrice, intlLocaleForUi } from '@/lib/format';
import { withNumerals } from '@ebda/shared';

// The numbers come from the API (statistics in code). This card only words them, and says "not enough sales yet"
// when the store or the product has too little history. Unknown is never shown as zero.

interface Horizon {
  days: 30 | 60 | 90;
  total: number;
  low: number;
  high: number;
}
type RevenueForecast =
  | { status: 'insufficient'; historyDays: number; neededDays: number }
  | { status: 'ok'; horizons: Horizon[]; lowAccuracy: boolean; asOf: string };
interface StockoutRow {
  productId: string;
  variantId: string | null;
  name: string;
  nameAr: string | null;
  variantName: string | null;
  variantNameAr?: string | null;
  stock: number;
  stockoutDate: string;
  daysOfCover: number;
  demand30d: number;
  confidence: 'low' | 'medium' | 'high';
}
interface ForecastData {
  revenue: RevenueForecast;
  stockout: {
    rows: StockoutRow[];
    notEnoughSales: number;
    fineForNow: number;
    capped?: boolean;
    maxProducts?: number;
  };
}

export function SalesForecast({ storeId }: { storeId: string }) {
  const t = useT('insights.dashboard.forecast');
  const locale = useLocale();
  const [data, setData] = useState<ForecastData | null>(null);
  const [failed, setFailed] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let live = true;
    setFailed(false);
    apiGet<ForecastData>(`/api/v1/stores/${storeId}/insights/forecast`)
      .then(({ data: d, error }) => {
        if (!live) return;
        if (error || !d) setFailed(true);
        else setData(d);
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [storeId, reload]);

  const day = (iso: string) =>
    new Date(`${iso}T12:00:00Z`).toLocaleDateString(
      intlLocaleForUi(),
      withNumerals({ day: 'numeric', month: 'long', timeZone: 'UTC' })
    );

  return (
    <section aria-labelledby="forecast-title" className="space-y-4">
      <h2 id="forecast-title" className="text-base font-semibold">
        {t('title')}
      </h2>
      {failed && (
        <div className="flex flex-wrap items-center gap-3 rounded-md border border-border px-4 py-3 text-sm text-muted-foreground">
          <span>{t('loadFailed')}</span>
          <Button variant="outline" size="lg" onClick={() => setReload(k => k + 1)}>
            {t('retry')}
          </Button>
        </div>
      )}
      {!failed && !data && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2" aria-hidden>
          <div className="h-64 animate-pulse rounded-md border border-border bg-muted/40" />
          <div className="h-64 animate-pulse rounded-md border border-border bg-muted/40" />
        </div>
      )}
      {data && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="space-y-3 rounded-md border border-border p-4">
            <h3 className="text-sm font-semibold">{t('salesTitle')}</h3>
            {data.revenue.status === 'insufficient' ? (
              <div className="space-y-1">
                <p className="text-base font-medium">{t('notEnoughSales')}</p>
                <p className="text-sm text-muted-foreground">
                  {t('needWeeks', {
                    weeks: Math.round(data.revenue.neededDays / 7),
                    days: data.revenue.historyDays,
                  })}
                </p>
              </div>
            ) : (
              <>
                <ul className="space-y-3">
                  {data.revenue.horizons.map(h => (
                    <li key={h.days}>
                      <span className="flex items-baseline justify-between gap-3">
                        <span className="text-sm text-muted-foreground">
                          {t('nextDays', { days: h.days })}
                        </span>
                        <span className="text-lg font-semibold tabular-nums">
                          {formatPrice(h.total)}
                        </span>
                      </span>
                      {h.low < h.high && (
                        <span className="block text-end text-sm text-muted-foreground">
                          {t('range', { low: formatPrice(h.low), high: formatPrice(h.high) })}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
                {data.revenue.lowAccuracy && (
                  <p className="text-sm font-medium">{t('lowAccuracy')}</p>
                )}
                <p className="text-sm text-muted-foreground">{t('salesBasis')}</p>
              </>
            )}
          </div>

          <div className="space-y-3 rounded-md border border-border p-4">
            <h3 className="text-sm font-semibold">{t('stockTitle')}</h3>
            {data.stockout.rows.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {data.stockout.fineForNow > 0 ? t('noneRunningOut') : t('notEnoughProducts')}
              </p>
            ) : (
              <ul className="divide-y divide-border">
                {data.stockout.rows.map(r => {
                  const name = (locale === 'ar' && r.nameAr ? r.nameAr : r.name) as string;
                  const variant =
                    locale === 'ar' && r.variantNameAr ? r.variantNameAr : r.variantName;
                  return (
                    <li
                      key={`${r.productId}:${r.variantId ?? ''}`}
                      className="flex min-h-11 items-center justify-between gap-3 py-2"
                    >
                      <span className="min-w-0">
                        <span className="line-clamp-2 text-sm font-medium">
                          {name}
                          {variant ? ' - '.concat(variant) : ''}
                        </span>
                        <span className="block text-sm text-muted-foreground">
                          {t('inStock', { stock: r.stock })} · {t(`confidence_${r.confidence}`)}
                        </span>
                      </span>
                      <span className="shrink-0 text-end text-sm">
                        <span className="block font-medium">
                          {t('runsOut', { date: day(r.stockoutDate) })}
                        </span>
                        <span className="block text-sm text-muted-foreground">
                          {r.daysOfCover === 0 ? t('today') : t('inDays', { days: r.daysOfCover })}
                        </span>
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
            {data.stockout.capped && (
              <p className="text-sm text-muted-foreground">
                {t('cappedProducts', { count: data.stockout.maxProducts ?? 300 })}
              </p>
            )}
            {data.stockout.notEnoughSales > 0 && (
              <p className="text-sm text-muted-foreground">
                {t('thinProducts', { count: data.stockout.notEnoughSales })}
              </p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
