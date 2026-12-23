'use client';

import { formatDate } from '@/lib/format';
import { useEffect, useMemo, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { AdminLayout } from '@/components/AdminLayout';
import { DateRangePicker } from '@/components/DateRangePicker';
import { SearchInput } from '@/components/SearchInput';
import { DataTable, type DataTableColumn } from '@/components/mobile/DataTable';
import { useT } from '@/i18n/useT';
import { apiGet, apiPost } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { productLabel } from '@/lib/product-label';
import { useLocale } from 'next-intl';
import { useToast } from '@ebda/ui';
import { Button } from '@/components/ui/Button';
import { ErrorState } from '@/components/ErrorState';
import type { Period, ResolvedDateRange } from '../../analytics/_components/types';
import { resolveDateRange } from '../../analytics/_components/types';
import { localizeVariantTitle, reportRangeQueryString, minorToDecimalString } from '@ebda/shared';
import { SignedNumber } from '@ebda/ui';
import { EmptyState } from '@/components/EmptyState';

// ─── Types ────────────────────────────────────────────────────────────────────

interface AdjustmentRow {
  id: string;
  adjustmentNumber: string;
  type: string;
  status: 'draft' | 'posted';
  createdAt: string;
  totalValueImpact: number;
  items?: Array<{
    id: string;
    deltaQty: number;
    unitCost?: number;
    product?: { name: string; nameAr?: string | null } | null;
    variant?: { sku: string | null; title?: string | null; titleAr?: string | null } | null;
  }>;
}

// ─── Component ────────────────────────────────────────────────────────────────

export default function StockAdjustmentsPage() {
  const params = useParams();
  const storeId = params?.id as string;
  const router = useRouter();
  const t = useT('stock.adjustments');
  const tc = useT('common');
  const locale = useLocale();
  const { user } = useAuth();
  // the server takes approval from a store admin only
  const canApprove = user?.role === 'store_admin' || user?.role === 'super_admin';
  const { success: toastSuccess, error: toastError } = useToast();
  const [approving, setApproving] = useState<string | null>(null);

  const [period, setPeriod] = useState<Period>('last_30');
  const [customRange, setCustomRange] = useState<ResolvedDateRange | undefined>(undefined);

  const [adjustments, setAdjustments] = useState<AdjustmentRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Debounced search term — client-side filter over adjustment number and type.
  const [search, setSearch] = useState('');
  const [retryKey, setRetryKey] = useState(0);

  useEffect(() => {
    if (!storeId) return;
    // Shared report-range contract: the picked days in the viewer's timezone
    // (the date-only from/to were read as UTC days).
    const rangeQs = reportRangeQueryString(resolveDateRange(period, customRange));
    apiGet<AdjustmentRow[]>(`/api/v1/stores/${storeId}/stock-adjustments?${rangeQs}`)
      .then(({ data, error: apiError }) => {
        if (apiError) {
          setError(apiError.message);
        } else {
          setAdjustments(data ?? []);
        }
      })
      .catch(() => setError(t('loadFailed')));
  }, [storeId, period, customRange, retryKey]);

  // One press: the button is off while the request runs, and the server posts a draft once (a second post is refused).
  async function approve(adj: AdjustmentRow) {
    setApproving(adj.id);
    const { error: apiError } = await apiPost(
      `/api/v1/stores/${storeId}/stock-adjustments/${adj.id}/post`,
      {}
    );
    if (apiError) toastError(t('approveFailed'), apiError.message);
    else toastSuccess(t('approved', { number: adj.adjustmentNumber }));
    setApproving(null);
    setRetryKey(k => k + 1);
  }

  // Client-side filter: match adjustment number or type (case-insensitive).
  const filteredAdjustments = useMemo(() => {
    if (!adjustments) return adjustments;
    if (!search.trim()) return adjustments;
    const q = search.toLowerCase();
    return adjustments.filter(
      adj =>
        adj.adjustmentNumber.toLowerCase().includes(q) ||
        adj.type.replace(/_/g, ' ').toLowerCase().includes(q)
    );
  }, [adjustments, search]);

  const columns: DataTableColumn<AdjustmentRow>[] = [
    {
      header: t('number'),
      primaryOnMobile: true,
      className: 'w-28',
      cell: adj => <span className="font-mono text-xs">{adj.adjustmentNumber}</span>,
    },
    {
      header: t('type'),
      className: 'w-32',
      cell: adj => (
        <span className="text-muted-foreground">
          {/* Localized adjustment-type label. */}
          {t(`types.${adj.type}`)}
        </span>
      ),
    },
    {
      header: t('status'),
      mobileBadge: true,
      className: 'w-24',
      cell: adj => {
        const isDraft = adj.status === 'draft';
        return (
          <span
            className={`inline-block px-2 py-0.5 rounded-md text-xs font-medium ${
              isDraft ? 'bg-warning/10 text-warning-ink' : 'bg-success/10 text-success-ink'
            }`}
          >
            {t(`statuses.${adj.status}`)}
          </span>
        );
      },
    },
    {
      header: t('date'),
      className: 'w-32',
      cell: adj => <span className="text-muted-foreground">{formatDate(adj.createdAt)}</span>,
    },
    {
      header: t('impact'),
      alignEnd: true,
      cell: adj => {
        // a line with no cost price makes the total unknown; a green 0.00 would say nothing was lost
        if (adj.items?.some(item => item.deltaQty !== 0 && item.unitCost === 0))
          return <span className="text-muted-foreground">—</span>;
        return (
          <span
            className={`font-mono text-xs font-semibold ${
              adj.totalValueImpact < 0
                ? 'text-destructive-ink'
                : adj.totalValueImpact > 0
                  ? 'text-success-ink'
                  : 'text-muted-foreground'
            }`}
          >
            <SignedNumber
              value={adj.totalValueImpact}
              plus
              format={abs => minorToDecimalString(abs)}
            />
          </span>
        );
      },
    },
    {
      header: '',
      alignEnd: true,
      mobileActions: true,
      cell: adj =>
        adj.status === 'draft' && canApprove ? (
          <div className="flex flex-col items-start gap-1 md:items-end">
            {/* what approving changes, read before the press */}
            <ul className="text-xs text-muted-foreground">
              {(adj.items ?? []).map(item => (
                <li key={item.id}>
                  {item.product ? productLabel(item.product, locale) : ''}
                  {item.variant
                    ? ` (${localizeVariantTitle(item.variant.title, item.variant.titleAr, locale === 'ar') || item.variant.sku || ''})`
                    : ''}{' '}
                  <SignedNumber value={item.deltaQty} plus format={abs => String(abs)} />
                </li>
              ))}
            </ul>
            <Button
              type="button"
              size="sm"
              disabled={approving !== null}
              onClick={() => void approve(adj)}
            >
              {t('approve')}
            </Button>
          </div>
        ) : null,
    },
  ];

  return (
    <AdminLayout
      title={t('title')}
      subtitle={t('description')}
      actions={
        <Button onClick={() => router.push(`/stores/${storeId}/stock/adjustments/new`)}>
          {t('newButton')}
        </Button>
      }
    >
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <DateRangePicker
          period={period}
          custom={customRange}
          onChange={(p, c) => {
            setPeriod(p);
            if (c) setCustomRange(c);
          }}
        />
        <SearchInput
          value={search}
          onSearch={setSearch}
          placeholder={t('searchPlaceholder')}
          className="w-full sm:w-64"
        />
      </div>

      {error && (
        <ErrorState
          message={error}
          onRetry={() => {
            setError(null);
            setRetryKey(k => k + 1);
          }}
        />
      )}

      {!adjustments && !error && (
        <div className="p-6 text-muted-foreground text-sm">{tc('loading')}</div>
      )}

      {adjustments && !error && (
        <div className="page-full space-y-4">
          <DataTable<AdjustmentRow>
            ariaLabel={t('title')}
            columns={columns}
            rows={filteredAdjustments ?? adjustments}
            rowKey={adj => adj.id}
            emptyState={
              <EmptyState
                card
                icon="M4 7h16M4 12h16M4 17h10"
                title={t('emptyState')}
                action={{
                  label: t('newButton'),
                  href: `/stores/${storeId}/stock/adjustments/new`,
                }}
              />
            }
          />
        </div>
      )}
    </AdminLayout>
  );
}
