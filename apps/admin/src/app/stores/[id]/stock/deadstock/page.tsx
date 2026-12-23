'use client';

import { useEffect, useState, useCallback } from 'react';
import { storeTimeZone } from '@/lib/store-time';
import { useParams } from 'next/navigation';
import { AdminLayout } from '@/components/AdminLayout';
import { useT } from '@/i18n/useT';
import { useLocale } from 'next-intl';
import { productLabel } from '@/lib/product-label';
import { ArrowStart, ArrowEnd } from '@/components/ArrowStart';
import { useAuth } from '@/lib/auth';
import { apiGet, apiPost } from '@/lib/api';
import { useQueuedScan } from '@/hooks/useQueuedScan';
import { ScanNotAvailable, type ScanState } from '../_components/ScanNotAvailable';
import { formatPrice } from '@/lib/format';
import { intlLocale, withNumerals } from '@ebda/shared';

import { Button } from '@/components/ui/Button';
// ─── Types ────────────────────────────────────────────────────────────────────

interface DeadstockProduct {
  id: string;
  name: string;
  nameAr?: string | null;
  sku: string | null;
}

interface DeadStockFlag {
  id: string;
  productId: string;
  daysSinceSale: number;
  stockOnHand: number;
  /** null = the product has no cost price, so its value is unknown. */
  stockValueFils: number | null;
  suggestedDiscountBps: number;
  clearanceCopyEn: string;
  clearanceCopyAr: string | null;
  status: 'open' | 'accepted_clearance' | 'dismissed' | 'expired';
  couponCode: string | null;
  product: DeadstockProduct;
  scannedAt: string;
}

interface ListMeta {
  page: number;
  perPage: number;
  total: number;
  totalPages: number;
}

/** The scan records "no paid sale ever" as 9999 days. */
const NEVER_SOLD_DAYS = 9999;

// ─── Flag card ────────────────────────────────────────────────────────────────

function FlagCard({
  item,
  locale,
  onClearance,
  onDismiss,
  t,
  tc,
}: {
  item: DeadStockFlag;
  locale: string;
  onClearance: (id: string) => void;
  onDismiss: (id: string) => void;
  t: (k: string, p?: Record<string, string | number>) => string;
  tc: (k: string) => string;
}) {
  const [running, setRunning] = useState(false);
  const [dismissing, setDismissing] = useState(false);
  const discountPct = Math.round(item.suggestedDiscountBps / 100);

  async function handleClearance() {
    if (running || dismissing) return;
    setRunning(true);
    await onClearance(item.id);
    setRunning(false);
  }

  async function handleDismiss() {
    if (running || dismissing) return;
    setDismissing(true);
    await onDismiss(item.id);
    setDismissing(false);
  }

  return (
    <div className="rounded-md border border-border bg-card p-4 space-y-3">
      {/* Header */}
      <div className="space-y-0.5">
        <p className="font-medium text-sm">{productLabel(item.product, locale)}</p>
        {item.product.sku && (
          <p className="text-xs text-muted-foreground font-mono">{item.product.sku}</p>
        )}
      </div>

      {/* AI clearance copy in the UI language; the Arabic text may be absent, then English (as on the reorder page) */}
      <p className="text-sm text-muted-foreground leading-relaxed" dir="auto">
        {(locale === 'ar' && item.clearanceCopyAr) || item.clearanceCopyEn}
      </p>

      {/* Details grid */}
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
        <div>
          <span className="text-muted-foreground">
            {item.daysSinceSale >= NEVER_SOLD_DAYS
              ? t('card.neverSold')
              : t('card.daysSinceSale', { days: item.daysSinceSale })}
          </span>
        </div>
        <div>
          <span className="text-muted-foreground">{t('card.stockValue')}: </span>
          {item.stockValueFils === null ? (
            <span className="font-medium text-muted-foreground">{t('card.valueUnknown')}</span>
          ) : (
            <span className="font-medium font-mono">{formatPrice(item.stockValueFils)}</span>
          )}
        </div>
        <div>
          <span className="text-muted-foreground">{t('card.suggestedDiscount')}: </span>
          <span className="font-medium text-warning-ink">{discountPct}%</span>
        </div>
      </div>

      {/* Actions */}
      <div className="flex gap-2 pt-1">
        <Button
          type="button"
          onClick={handleClearance}
          disabled={running || dismissing}
          variant="default"
          size="sm"
          className="flex-1"
        >
          {running ? tc('saving') : t('card.runClearance')}
        </Button>
        <Button
          type="button"
          onClick={handleDismiss}
          disabled={running || dismissing}
          variant="outline"
          size="sm"
          className="text-muted-foreground"
        >
          {dismissing ? tc('saving') : t('card.dismiss')}
        </Button>
      </div>
    </div>
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function DeadstockPage() {
  const params = useParams();
  const storeId = params?.id as string;
  const locale = useLocale();
  const t = useT('stock.deadstock');
  const tc = useT('common');
  const { user } = useAuth();
  // The API says whether this shop's plan has the check (the same rule the check itself asks).
  const [scan, setScan] = useState<ScanState | null>(null);
  const scanOff = scan?.scanAvailable === false;
  const canScan =
    scan?.scanAvailable === true && (user?.role === 'store_admin' || user?.role === 'super_admin');

  const [items, setItems] = useState<DeadStockFlag[]>([]);
  const [meta, setMeta] = useState<ListMeta | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lastScanned, setLastScanned] = useState<string | null>(null);
  const [valueUnknownCount, setValueUnknownCount] = useState(0);

  const load = useCallback(
    async (page = 1, silent = false): Promise<string | null> => {
      if (!storeId) return null;
      if (!silent) setLoading(true);
      const { data, error: apiError } = await apiGet<
        { data: DeadStockFlag[]; meta: ListMeta; valueUnknownCount?: number } & ScanState
      >(`/api/v1/stores/${storeId}/stock/deadstock-flags?status=open&page=${page}&perPage=20`);
      setLoading(false);
      if (apiError) {
        if (!silent) setError(apiError.message);
        return null;
      }
      if (data) {
        const off = data.scanAvailable === false;
        setItems(off ? [] : data.data);
        setMeta(off ? null : data.meta);
        setScan(data);
        setValueUnknownCount(off ? 0 : (data.valueUnknownCount ?? 0));
        if (data.data.length > 0) {
          setLastScanned(data.data[0].scannedAt);
          return data.data[0].scannedAt;
        }
      }
      return null;
    },
    [storeId]
  );

  useEffect(() => {
    load();
  }, [load]);

  async function handleClearance(id: string) {
    const { error: apiError } = await apiPost(
      `/api/v1/stores/${storeId}/stock/deadstock-flags/${id}/clearance`,
      {}
    );
    if (!apiError) {
      setItems(prev => prev.filter(f => f.id !== id));
    }
  }

  async function handleDismiss(id: string) {
    const { error: apiError } = await apiPost(
      `/api/v1/stores/${storeId}/stock/deadstock-flags/${id}/dismiss`,
      {}
    );
    if (!apiError) {
      setItems(prev => prev.filter(f => f.id !== id));
    }
  }

  const { running: rescanning, start: handleRescan } = useQueuedScan({
    path: `/api/v1/stores/${storeId}/stock/deadstock-scan/run-now`,
    reload: () => load(1, true),
    currentStamp: lastScanned,
    t,
  });

  return (
    <AdminLayout title={t('title')}>
      <div className="page-reading space-y-6">
        {/* Header bar */}
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <div className="space-y-1">
            <p className="text-sm text-muted-foreground">{t('description')}</p>
            {lastScanned && (
              <p className="text-xs text-muted-foreground">
                {t('lastScanned', {
                  time: new Intl.DateTimeFormat(
                    intlLocale(locale),
                    withNumerals({
                      dateStyle: 'medium',
                      timeStyle: 'short',
                      timeZone: storeTimeZone(),
                    })
                  ).format(new Date(lastScanned)),
                })}
              </p>
            )}
          </div>
          {canScan && (
            <Button
              type="button"
              onClick={handleRescan}
              disabled={rescanning}
              variant="outline"
              size="sm"
            >
              {rescanning ? tc('loading') : t('rescanNow')}
            </Button>
          )}
        </div>

        {/* Error */}
        {error && <p className="text-sm text-destructive-ink">{error}</p>}

        {/* Loading */}
        {loading && <p className="text-sm text-muted-foreground">{tc('loading')}</p>}

        {/* Empty state */}
        {!loading && !error && scan && scanOff && (
          <ScanNotAvailable scan={scan} unlocks={t('unlocks')} off={t('emptyNoScan')} />
        )}
        {!loading && !error && !scanOff && items.length === 0 && (
          <div className="rounded-md border border-border bg-muted/10 p-6 text-center">
            <p className="text-sm text-muted-foreground">{t('empty')}</p>
          </div>
        )}

        {/* Flags whose product has no cost price — value unknown */}
        {!loading && !error && valueUnknownCount > 0 && (
          <div className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning-ink">
            {t('valueUnknownBanner', { count: valueUnknownCount })}
          </div>
        )}

        {/* Cards */}
        {items.length > 0 && (
          <div className="space-y-4">
            {items.map(item => (
              <FlagCard
                locale={locale}
                key={item.id}
                item={item}
                onClearance={handleClearance}
                onDismiss={handleDismiss}
                t={t}
                tc={tc}
              />
            ))}
          </div>
        )}

        {/* Pagination */}
        {meta && meta.totalPages > 1 && (
          <div className="flex items-center gap-2 text-sm">
            <Button
              type="button"
              disabled={meta.page === 1}
              onClick={() => load(meta.page - 1)}
              aria-label={t('pagePrev')}
              variant="outline"
              size="icon-sm"
            >
              <ArrowStart />
            </Button>
            <span className="text-muted-foreground">
              <bdi dir="ltr">
                {meta.page} / {meta.totalPages}
              </bdi>
            </span>
            <Button
              type="button"
              disabled={meta.page >= meta.totalPages}
              onClick={() => load(meta.page + 1)}
              aria-label={t('pageNext')}
              variant="outline"
              size="icon-sm"
            >
              <ArrowEnd />
            </Button>
          </div>
        )}
      </div>
    </AdminLayout>
  );
}
