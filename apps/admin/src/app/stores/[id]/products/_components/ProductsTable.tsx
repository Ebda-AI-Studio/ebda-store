'use client';

import { buttonVariants } from '@/components/ui/Button';
import { RowCheckbox } from '@/components/ui/RowCheckbox';
import Link from 'next/link';
import { RowActions } from '@/components/RowActions';
import Image from 'next/image';
import { formatPrice } from '../../../../../lib/format';
import { useT } from '@/i18n/useT';
import { productLabel } from '@/lib/product-label';
import { useLocale } from 'next-intl';
import { DataTable, type DataTableColumn } from '@/components/mobile/DataTable';
import { SkuText } from '@/components/SkuText';
import { StatusBadge } from './StatusBadge';
import { EmptyProductsState } from './EmptyProductsState';
import type { Product } from './types';

interface ProductsTableProps {
  storeId: string;
  /** Current products-list URL (path + filters/search/page), used as the
   *  `returnTo` target so edit/view links land back on this exact view. */
  listUrl: string;
  products: Product[];
  loading: boolean;
  hasActiveFilters: boolean;
  /** Empty default Active view: switch to the Drafts view. */
  onShowDrafts?: () => void;
  onRequestDelete: (product: Product) => void;
  selectedIds: Set<string>;
  onToggleSelect: (id: string) => void;
  onToggleSelectAll: (ids: string[]) => void;
}

export function ProductsTable({
  storeId,
  listUrl,
  products,
  loading,
  hasActiveFilters,
  onShowDrafts,
  onRequestDelete,
  selectedIds,
  onToggleSelect,
  onToggleSelectAll,
}: ProductsTableProps) {
  const t = useT('products.list');
  // Localize the product name + image alt to the active admin locale.
  // Arabic merchants used to see English labels they didn't write.
  const locale = useLocale();
  const isRtl = locale === 'ar';

  if (loading) {
    return (
      <div className="space-y-3">
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} className="rounded-md border border-border bg-card p-4 shadow-sm">
            <div className="flex items-center gap-3">
              <div className="h-12 w-12 rounded-lg force-skeleton" />
              <div className="flex-1 space-y-2">
                <div className="h-4 w-40 force-skeleton" />
                <div className="h-3 w-24 force-skeleton" />
              </div>
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (products.length === 0) {
    return (
      <EmptyProductsState
        storeId={storeId}
        hasActiveFilters={hasActiveFilters}
        listUrl={listUrl}
        onShowDrafts={onShowDrafts}
      />
    );
  }

  function productThumb(product: Product) {
    const displayName =
      (isRtl ? product.nameAr || product.name : product.name || product.nameAr) ?? '';
    return (
      <div className="h-10 w-10 rounded-lg bg-muted overflow-hidden shrink-0">
        {product.images?.[0] ? (
          <Image
            src={product.images[0].url}
            alt={displayName}
            width={40}
            height={40}
            className="h-full w-full object-cover"
          />
        ) : (
          <div className="h-full w-full flex items-center justify-center text-muted-foreground">
            <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={1.5}
                d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z"
              />
            </svg>
          </div>
        )}
      </div>
    );
  }

  const allPageIds = products.map(p => p.id);
  const allSelected = allPageIds.length > 0 && allPageIds.every(id => selectedIds.has(id));
  const someSelected = allPageIds.some(id => selectedIds.has(id));

  const allColumns: DataTableColumn<Product>[] = [
    {
      header: '',
      className: 'w-10',
      // Custom header checkbox is injected via the table override below.
      cell: product => (
        <RowCheckbox
          checked={selectedIds.has(product.id)}
          onChange={() => onToggleSelect(product.id)}
          stopPropagation
          ariaLabel={t('selectProduct', { name: productLabel(product, locale) })}
        />
      ),
    },
    {
      header: t('table.product'),
      primaryOnMobile: true,
      cell: product => {
        const displayName =
          (isRtl ? product.nameAr || product.name : product.name || product.nameAr) ?? '';
        return (
          <div className="flex items-center gap-3">
            {productThumb(product)}
            <div className="min-w-0">
              {/* The whole name, on two lines when it must; the SKU gives way, and the actions stay pinned. */}
              <p className="font-medium text-foreground md:min-w-40">{displayName}</p>
              {product.hasVariants && (
                <span className="text-xs text-info-ink">
                  {product.variantCount
                    ? t('table.variantCount', { count: product.variantCount })
                    : t('table.hasVariants')}
                </span>
              )}
            </div>
          </div>
        );
      },
    },
    {
      header: t('table.sku'),
      className: 'whitespace-nowrap',
      cell: product => (
        <SkuText
          text={product.sku || '-'}
          className="text-sm text-muted-foreground font-mono md:max-w-28 2xl:max-w-48"
        />
      ),
    },
    {
      header: t('table.price'),
      className: 'whitespace-nowrap',
      // For variant products the listed price is the cheapest variant
      // (set by scripts/backfill-variant-parent-prices.mjs). Surface
      // a "from" prefix so the merchant doesn't read a single price
      // and assume that's THE price across every size — clicking
      // through to the product takes them to the per-variant table.
      cell: product => (
        <span className="text-sm font-medium">
          {product.hasVariants && (
            <>
              <span className="text-xs text-muted-foreground">{t('priceFrom')}</span>{' '}
            </>
          )}
          {formatPrice(product.price)}
        </span>
      ),
    },
    {
      header: t('table.profit'),
      cell: product => {
        if (product.costPrice == null) {
          return (
            <span className="text-muted-foreground/70" title={t('table.profitHint')}>
              —
            </span>
          );
        }
        const margin = product.price - product.costPrice;
        const profitable = margin > 0;
        return (
          <span
            className={`font-medium ${profitable ? 'text-success-ink' : 'text-destructive-ink'}`}
          >
            {formatPrice(margin)}
          </span>
        );
      },
    },
    {
      header: t('table.inventory'),
      cell: product => {
        // Variant products carry their stock on the variants, so the API returns
        // a variant-aware `totalInventory`. Resolve + colour against that value so
        // a variant product with stock isn't shown as a red zero.
        // The server resolves it from the variant ROWS (not the drifting column).
        const resolvedInventory = product.totalInventory ?? product.inventory;
        // "Low" is the merchant's own number for this product, as on the stock screen.
        const isLow =
          product.lowStockThreshold == null
            ? resolvedInventory < 10
            : resolvedInventory <= product.lowStockThreshold;
        return (
          <span
            className={`text-sm font-medium ${
              resolvedInventory === 0
                ? 'text-destructive-ink'
                : isLow
                  ? 'text-warning-ink'
                  : 'text-success-ink'
            }`}
          >
            {resolvedInventory}
          </span>
        );
      },
    },
    {
      header: t('table.status'),
      mobileBadge: true,
      cell: product => <StatusBadge status={product.status} />,
    },
    {
      header: t('table.actions'),
      alignEnd: true,
      mobileActions: true,
      pinEnd: true,
      cell: product => (
        <div className="flex items-center gap-2 md:justify-end">
          <RowActions
            menuLabel={t('actions.menu', { name: productLabel(product, locale) })}
            primary={
              <Link
                href={`/stores/${storeId}/products/${product.id}/edit?returnTo=${encodeURIComponent(listUrl)}`}
                className={buttonVariants({ variant: 'outline', size: 'sm' })}
              >
                {t('actions.edit')}
              </Link>
            }
            items={[
              ...(product.hasVariants
                ? [
                    {
                      label: t('actions.variants'),
                      href: `/stores/${storeId}/products/${product.id}/variants`,
                    },
                  ]
                : []),
              {
                label: t('actions.overview'),
                href: `/stores/${storeId}/products/${product.id}/edit?tab=overview&returnTo=${encodeURIComponent(listUrl)}`,
              },
              {
                label: t('actions.delete'),
                destructive: true,
                onSelect: () => onRequestDelete(product),
              },
            ]}
          />
        </div>
      ),
    },
  ];
  // A column that is empty on every row of the page says nothing: it shows once one product has a value.
  const hidden = new Set<unknown>();
  if (products.length > 0) {
    if (!products.some(p => p.sku)) hidden.add(t('table.sku'));
    if (!products.some(p => p.costPrice != null)) hidden.add(t('table.profit'));
  }
  const columns = allColumns.filter(c => !hidden.has(c.header));

  return (
    <div className="relative">
      {/* Inject the select-all checkbox into the first column header using a
          sibling overlay so we don't have to change DataTable's internals. */}
      <div className="hidden md:flex absolute top-0 start-0 h-11 w-10 items-center justify-center z-10 pointer-events-auto">
        <RowCheckbox
          checked={allSelected}
          indeterminate={!allSelected && someSelected}
          onChange={() => onToggleSelectAll(allPageIds)}
          ariaLabel={t('selectAllOnPage')}
        />
      </div>
      <DataTable<Product>
        dense
        ariaLabel={t('table.label')}
        columns={columns}
        rows={products}
        rowKey={p => p.id}
      />
    </div>
  );
}
