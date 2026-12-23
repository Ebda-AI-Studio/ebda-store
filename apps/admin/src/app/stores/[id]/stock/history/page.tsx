'use client';

import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { useLocale } from 'next-intl';
import { SignedNumber } from '@ebda/ui';
import { AdminLayout } from '@/components/AdminLayout';
import { DataTable, type DataTableColumn } from '@/components/mobile/DataTable';
import { EmptyState } from '@/components/EmptyState';
import { ErrorState } from '@/components/ErrorState';
import { Button } from '@/components/ui/Button';
import { useT } from '@/i18n/useT';
import { apiGet } from '@/lib/api';
import { formatDateTime } from '@/lib/format';

/** One change of a product's stock, newest first (`GET /stores/:id/inventory/history`: who, when, why, which order). */
interface HistoryRow {
  id: string;
  type: string;
  quantity: number;
  newStock: number;
  reason: string | null;
  reference: string | null;
  createdAt: string;
  product: { id: string; name: string; nameAr: string | null; sku: string | null } | null;
}

interface Page {
  history: HistoryRow[];
  pagination: { page: number; totalPages: number };
}

export default function StockHistoryPage() {
  const storeId = useParams()?.id as string;
  const t = useT('stock.history');
  const tc = useT('common');
  const [rows, setRows] = useState<HistoryRow[] | null>(null);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [failed, setFailed] = useState(false);
  const [moreFailed, setMoreFailed] = useState(false);
  const ar = useLocale() === 'ar';

  const load = useCallback(
    async (p: number) => {
      const { data, error } = await apiGet<Page>(
        `/api/v1/stores/${storeId}/inventory/history?page=${p}&limit=30`
      );
      if (error || !data) return p > 1 ? setMoreFailed(true) : setFailed(true);
      setMoreFailed(false);
      setFailed(false);
      setPage(p);
      setTotalPages(data.pagination.totalPages);
      setRows(prev => (p === 1 ? data.history : [...(prev ?? []), ...data.history]));
    },
    [storeId]
  );

  useEffect(() => {
    if (storeId) void load(1);
  }, [storeId, load]);

  const columns: DataTableColumn<HistoryRow>[] = [
    {
      header: t('product'),
      primaryOnMobile: true,
      cell: r => (
        <span dir="auto">
          {(ar ? r.product?.nameAr || r.product?.name : r.product?.name || r.product?.nameAr) ||
            r.product?.sku ||
            '-'}
        </span>
      ),
    },
    {
      header: t('change'),
      mobileBadge: true,
      alignEnd: true,
      cell: r => (
        <span
          className={`font-mono text-xs font-semibold ${r.quantity < 0 ? 'text-destructive-ink' : 'text-success-ink'}`}
        >
          <SignedNumber value={r.quantity} plus />
        </span>
      ),
    },
    {
      header: t('stock'),
      alignEnd: true,
      cell: r => <span className="font-mono text-xs">{r.newStock}</span>,
    },
    {
      header: t('reason'),
      cell: r => (
        <span className="text-muted-foreground" dir="auto">
          {t.has(`types.${r.type}`) ? t(`types.${r.type}`) : r.type}
          {r.reason ? `: ${r.reason}` : ''}
        </span>
      ),
    },
    {
      header: t('reference'),
      cell: r => (
        <span className="font-mono text-xs text-muted-foreground" dir="ltr">
          {r.reference ?? '-'}
        </span>
      ),
    },
    {
      header: t('date'),
      cell: r => <span className="text-muted-foreground">{formatDateTime(r.createdAt)}</span>,
    },
  ];

  return (
    <AdminLayout title={t('title')} subtitle={t('description')}>
      {failed && !rows && <ErrorState message={t('loadFailed')} onRetry={() => void load(1)} />}
      {!rows && !failed && <div className="p-6 text-sm text-muted-foreground">{tc('loading')}</div>}
      {rows && (
        <div className="page-full space-y-4">
          <DataTable<HistoryRow>
            ariaLabel={t('title')}
            columns={columns}
            rows={rows}
            rowKey={r => r.id}
            emptyState={<EmptyState card icon="M4 7h16M4 12h16M4 17h10" title={t('emptyState')} />}
          />
          {moreFailed && (
            <p role="alert" className="text-sm text-destructive-ink">
              {t('loadFailed')}
            </p>
          )}
          {page < totalPages && (
            <Button variant="outline" onClick={() => void load(page + 1)}>
              {moreFailed ? t('retry') : t('more')}
            </Button>
          )}
        </div>
      )}
    </AdminLayout>
  );
}
