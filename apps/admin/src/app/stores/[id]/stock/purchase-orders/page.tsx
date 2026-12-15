'use client';

import { intlLocaleForUi } from '@/lib/format';
import { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { Button } from '@/components/ui/Button';
import { PageState } from '@/components/PageState';
import { AdminLayout } from '@/components/AdminLayout';
import { SearchInput } from '@/components/SearchInput';
import { DataTable } from '@/components/mobile/DataTable';
import { useT } from '@/i18n/useT';
import { OrderStatusBadge } from '@/components/OrderStatusBadge';
import { apiGetPage, type PageMeta } from '@/lib/api';
import { PageControls } from '@/components/PageControls';
import { minorToMajor, formatDate } from '@/lib/format';
import { withNumerals } from '@ebda/shared';
import { EmptyState } from '@/components/EmptyState';

// ─── Types ────────────────────────────────────────────────────────────────────

interface PurchaseOrder {
  id: string;
  poNumber: string;
  status: 'draft' | 'sent' | 'partial' | 'received' | 'cancelled';
  expectedDate: string | null;
  receivedAt: string | null;
  /** piastres: the API's field is `total` (the old `totalCost` never existed, 'NaN.NaN') */
  total: number;
  createdAt: string;
  supplier: {
    id: string;
    name: string;
  };
}

// ─── Status badge ─────────────────────────────────────────────────────────────

const PER_PAGE = 50;

// ─── Component ────────────────────────────────────────────────────────────────

export default function PurchaseOrdersPage() {
  const params = useParams();
  const storeId = params?.id as string;
  const router = useRouter();
  const t = useT('stock.purchaseOrders');

  const [orders, setOrders] = useState<PurchaseOrder[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Debounced search term — matched SERVER-side over PO number and supplier name, so it reaches
  // every PO and not just the first page (issue 2430).
  const [search, setSearch] = useState('');
  const [meta, setMeta] = useState<PageMeta | null>(null);
  const [page, setPage] = useState(1);
  const [retryKey, setRetryKey] = useState(0);

  useEffect(() => {
    if (!storeId) return;
    let stale = false;
    const qs = new URLSearchParams({ perPage: String(PER_PAGE), page: String(page) });
    if (search.trim()) qs.set('q', search.trim());
    // `apiGetPage` keeps the route's `meta` (total + pages) that `apiGet` drops.
    apiGetPage<PurchaseOrder>(`/api/v1/stores/${storeId}/purchase-orders?${qs}`)
      .then(({ data, meta: pageMeta, error: apiError }) => {
        if (stale) return; // a slower response for the previous search must not repaint
        if (apiError) {
          setError(apiError.message);
        } else {
          setError(null);
          setOrders(data ?? []);
          setMeta(pageMeta);
        }
      })
      .catch(() => {
        if (!stale) setError(t('loadFailed'));
      });
    return () => {
      stale = true;
    };
  }, [storeId, page, search, retryKey]);

  return (
    <AdminLayout
      title={t('title')}
      subtitle={t('description')}
      actions={
        <Button onClick={() => router.push(`/stores/${storeId}/stock/purchase-orders/new`)}>
          {t('newButton')}
        </Button>
      }
    >
      <div className="page-full space-y-4">
        <PageState
          loading={!orders && !error}
          error={error}
          onRetry={() => {
            setError(null);
            setRetryKey(k => k + 1);
          }}
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <SearchInput
              value={search}
              onSearch={value => {
                setSearch(value);
                // A new search is a new list: start it on page 1, batched with the term change so
                // exactly one request goes out (issue 2436).
                setPage(1);
              }}
              placeholder={t('searchPlaceholder')}
              className="w-full sm:w-64"
            />
          </div>

          {meta && (
            <p className="text-sm text-muted-foreground" data-testid="po-total">
              {t('totalCount', {
                total: meta.total.toLocaleString(intlLocaleForUi(), withNumerals()),
              })}
            </p>
          )}

          <DataTable<PurchaseOrder>
            ariaLabel={t('title')}
            columns={[
              {
                header: t('poNumber'),
                primaryOnMobile: true,
                className: 'w-28',
                cell: po => <span className="font-mono text-xs">{po.poNumber}</span>,
              },
              {
                header: t('supplier'),
                cell: po => (
                  <span className="truncate max-w-[10rem] block">{po.supplier.name}</span>
                ),
              },
              {
                header: t('status'),
                mobileBadge: true,
                className: 'w-28',
                cell: po => <OrderStatusBadge family="purchaseOrder" status={po.status} />,
              },
              {
                header: t('expectedDate'),
                className: 'w-28',
                cell: po => (
                  <span className="text-muted-foreground">
                    {po.expectedDate ? formatDate(po.expectedDate) : '—'}
                  </span>
                ),
              },
              {
                header: t('total'),
                alignEnd: true,
                className: 'w-28',
                cell: po => (
                  <span className="font-mono text-xs font-semibold">{minorToMajor(po.total)}</span>
                ),
              },
              {
                header: t('createdDate'),
                hideOnMobile: true,
                className: 'w-28',
                cell: po => (
                  <span className="text-muted-foreground">{formatDate(po.createdAt)}</span>
                ),
              },
            ]}
            rows={orders ?? []}
            rowKey={po => po.id}
            onRowClick={po => router.push(`/stores/${storeId}/stock/purchase-orders/${po.id}`)}
            emptyState={
              <EmptyState
                card
                icon="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2"
                title={t('emptyState')}
                action={{
                  label: t('newButton'),
                  href: `/stores/${storeId}/stock/purchase-orders/new`,
                }}
              />
            }
          />
          <PageControls meta={meta} onPageChange={setPage} />
        </PageState>
      </div>
    </AdminLayout>
  );
}
