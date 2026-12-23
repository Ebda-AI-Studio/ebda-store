'use client';

import { useEffect, useState, useCallback } from 'react';
import { storeTimeZone } from '@/lib/store-time';
import { useParams } from 'next/navigation';
import { useLocale } from 'next-intl';
import { AdminLayout } from '@/components/AdminLayout';
import { useT } from '@/i18n/useT';
import { ArrowStart, ArrowEnd } from '@/components/ArrowStart';
import { useAuth } from '@/lib/auth';
import { apiGet, apiPost } from '@/lib/api';
import { useQueuedScan } from '@/hooks/useQueuedScan';
import { ScanNotAvailable, type ScanState } from '../_components/ScanNotAvailable';
import { VariantText, useToast } from '@ebda/ui';
import { intlLocale, localizeVariantTitle, withNumerals } from '@ebda/shared';

import { Button, buttonVariants } from '@/components/ui/Button';
// ─── Types ────────────────────────────────────────────────────────────────────

interface ReorderProduct {
  id: string;
  name: string;
  nameAr?: string | null;
  sku: string | null;
}

/** The variant a per-variant suggestion is for (null = product with no variants). */
interface ReorderVariant {
  id: string;
  title: string;
  titleAr: string | null;
  sku: string | null;
}

interface ReorderSupplier {
  id: string;
  name: string;
}

interface ReorderSuggestion {
  id: string;
  productId: string;
  variantId: string | null;
  suggestedQty: number;
  velocity7d: number;
  urgencyDays: number;
  supplierId: string | null;
  reasoningEn: string;
  reasoningAr: string | null;
  status: 'open' | 'accepted' | 'dismissed' | 'expired';
  product: ReorderProduct;
  variant: ReorderVariant | null;
  supplier: ReorderSupplier | null;
  scannedAt: string;
}

interface ListMeta {
  page: number;
  perPage: number;
  total: number;
  totalPages: number;
}

// ─── Urgency badge ────────────────────────────────────────────────────────────

/** The reasoning in the UI language; the Arabic text may be absent (dropped by the post-check), then English. */
function reasoningFor(item: { reasoningEn: string; reasoningAr: string | null }, isAr: boolean) {
  return (isAr && item.reasoningAr) || item.reasoningEn;
}

function UrgencyBadge({
  days,
  t,
}: {
  days: number;
  t: (k: string, p?: Record<string, string | number>) => string;
}) {
  if (days < 3) {
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded-md text-xs font-medium bg-destructive/10 text-destructive-ink">
        {t('card.urgencyDays', { days })}
      </span>
    );
  }
  if (days < 7) {
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded-md text-xs font-medium bg-warning/10 text-warning-ink">
        {t('card.urgencyDays', { days })}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center px-2 py-0.5 rounded-md text-xs font-medium bg-muted text-muted-foreground">
      {t('card.urgencyDays', { days })}
    </span>
  );
}

// ─── Suggestion card ──────────────────────────────────────────────────────────

function SuggestionCard({
  item,
  onAccept,
  onDismiss,
  t,
  tc,
}: {
  item: ReorderSuggestion;
  /** Resolves with the reason when the order could not be created (shown on the card), else null. */
  onAccept: (id: string) => Promise<string | null>;
  onDismiss: (id: string) => void;
  t: (k: string, p?: Record<string, string | number>) => string;
  tc: (k: string) => string;
}) {
  const [accepting, setAccepting] = useState(false);
  const [dismissing, setDismissing] = useState(false);
  const [acceptError, setAcceptError] = useState<string | null>(null);
  const isAr = useLocale() === 'ar';
  const productName = (isAr && item.product.nameAr) || item.product.name;
  const variantName = localizeVariantTitle(item.variant?.title, item.variant?.titleAr, isAr);
  const sku = item.variant?.sku ?? item.product.sku;

  async function handleAccept() {
    if (accepting || dismissing) return;
    setAccepting(true);
    setAcceptError(null);
    const reason = await onAccept(item.id);
    setAcceptError(reason);
    setAccepting(false);
  }

  async function handleDismiss() {
    if (accepting || dismissing) return;
    setDismissing(true);
    await onDismiss(item.id);
    setDismissing(false);
  }

  return (
    <div className="rounded-md border border-border bg-card p-4 space-y-3">
      {/* Header row */}
      <div className="flex items-start justify-between gap-2">
        <div className="space-y-0.5 min-w-0">
          <p className="font-medium text-sm truncate">{productName}</p>
          {variantName && (
            <p className="text-xs text-foreground truncate">
              <span className="text-muted-foreground">{t('card.variantLabel')}: </span>
              <VariantText title={variantName} />
            </p>
          )}
          {sku && <p className="text-xs text-muted-foreground font-mono">{sku}</p>}
        </div>
        <UrgencyBadge days={item.urgencyDays} t={t} />
      </div>

      {/* RO1: both texts are stored, only the UI language renders (Arabic falls back to English when it was dropped) */}
      <p className="text-sm text-muted-foreground leading-relaxed" dir="auto">
        {reasoningFor(item, isAr)}
      </p>

      {/* Details row */}
      <div className="grid grid-cols-2 gap-2 text-xs">
        <div>
          <span className="text-muted-foreground">{t('card.qtyLabel')}: </span>
          <span className="font-medium">{item.suggestedQty}</span>
        </div>
        {item.supplier && (
          <div>
            <span className="text-muted-foreground">{t('card.supplierLabel')}: </span>
            <span className="font-medium">{item.supplier.name}</span>
          </div>
        )}
      </div>

      {/* Actions */}
      <div className="flex gap-2 pt-1">
        <Button
          type="button"
          onClick={handleAccept}
          disabled={accepting || dismissing}
          variant="default"
          size="sm"
          className="flex-1"
        >
          {accepting ? tc('saving') : t('card.draftPo')}
        </Button>
        <Button
          type="button"
          onClick={handleDismiss}
          disabled={accepting || dismissing}
          variant="outline"
          size="sm"
          className="text-muted-foreground"
        >
          {dismissing ? tc('saving') : t('card.dismiss')}
        </Button>
      </div>
      {/* A refused order says why on the card itself (the toast alone vanished before it was read). */}
      {acceptError && (
        <p
          role="alert"
          data-testid="draft-po-error"
          className="text-sm text-destructive-ink leading-relaxed"
        >
          {acceptError}
        </p>
      )}
    </div>
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function ReorderPage() {
  const params = useParams();
  const storeId = params?.id as string;
  const t = useT('stock.reorder');
  const tc = useT('common');
  const locale = useLocale();
  const { user } = useAuth();
  // The API says whether this shop's plan has the check (the same rule the check itself asks).
  const [scan, setScan] = useState<ScanState | null>(null);
  const scanOff = scan?.scanAvailable === false;
  const canScan =
    scan?.scanAvailable === true && (user?.role === 'store_admin' || user?.role === 'super_admin');
  const { success: toastSuccess, error: toastError } = useToast();

  const [items, setItems] = useState<ReorderSuggestion[]>([]);
  const [meta, setMeta] = useState<ListMeta | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lastScanned, setLastScanned] = useState<string | null>(null);

  const load = useCallback(
    async (page = 1, silent = false): Promise<string | null> => {
      if (!storeId) return null;
      if (!silent) setLoading(true);
      const { data, error: apiError } = await apiGet<
        { data: ReorderSuggestion[]; meta: ListMeta } & ScanState
      >(`/api/v1/stores/${storeId}/stock/reorder-suggestions?status=open&page=${page}&perPage=20`);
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

  async function handleAccept(id: string): Promise<string | null> {
    const { error: apiError } = await apiPost(
      `/api/v1/stores/${storeId}/stock/reorder-suggestions/${id}/accept`,
      {}
    );
    if (apiError) {
      toastError(t('draftPo.failed'), apiError.message || '');
      return apiError.message ? `${t('draftPo.failed')}: ${apiError.message}` : t('draftPo.failed');
    }
    setItems(prev => prev.filter(s => s.id !== id));
    toastSuccess(t('draftPo.created'));
    return null;
  }

  async function handleDismiss(id: string) {
    const { error: apiError } = await apiPost(
      `/api/v1/stores/${storeId}/stock/reorder-suggestions/${id}/dismiss`,
      {}
    );
    if (!apiError) {
      setItems(prev => prev.filter(s => s.id !== id));
    }
  }

  const { running: rescanning, start: handleRescan } = useQueuedScan({
    path: `/api/v1/stores/${storeId}/stock/reorder-scan/run-now`,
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
          <div className="flex flex-wrap gap-2">
            <a
              href={`/stores/${storeId}/stock/reorder/rules`}
              className={buttonVariants({ variant: 'outline', size: 'sm' })}
            >
              {t('rules.manage')}
            </a>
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
            <a
              href={`/stores/${storeId}/stock/reorder/rules`}
              className={`${buttonVariants({ variant: 'outline', size: 'sm' })} mt-4`}
            >
              {t('rules.emptyCta')}
            </a>
          </div>
        )}

        {/* Cards */}
        {items.length > 0 && (
          <div className="space-y-4">
            {items.map(item => (
              <SuggestionCard
                key={item.id}
                item={item}
                onAccept={handleAccept}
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
