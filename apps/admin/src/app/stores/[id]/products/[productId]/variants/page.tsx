'use client';

import { useEffect, useState, useCallback } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { ArrowStart } from '@/components/ArrowStart';
import { Button } from '@/components/ui/Button';
import { ErrorState } from '@/components/ErrorState';
import { useLocale } from 'next-intl';
import { useT } from '@/i18n/useT';
import { productLabel } from '@/lib/product-label';
import { AdminLayout } from '../../../../../../components/AdminLayout';
import { apiGet } from '../../../../../../lib/api';
import { formatPrice } from '../../../../../../lib/format';
import { SimpleVariantsForm } from './_components/SimpleVariantsForm';
import { OptionSwatchesEditor } from './_components/OptionSwatchesEditor';
import type { Option, Variant, ProductInfo } from './_components/types';

export default function ProductVariantsPage() {
  const params = useParams();
  const router = useRouter();
  const storeId = params?.id as string;
  const productId = params?.productId as string;
  const locale = useLocale();
  const t = useT('products.variants');
  const tSummary = useT('products.variants.summary');

  const [product, setProduct] = useState<ProductInfo | null>(null);
  const [options, setOptions] = useState<Option[]>([]);
  const [variants, setVariants] = useState<Variant[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  // A failed read is not a deleted product: only the server's own 404 says "not found".
  const [loadError, setLoadError] = useState<string | null>(null);

  const fetchVariants = useCallback(async () => {
    try {
      const { data, error } = await apiGet<{
        product: ProductInfo;
        options: Option[];
        variants: Variant[];
      }>(`/api/v1/stores/${storeId}/products/${productId}/variants`);

      setLoadError(error && error.status !== 404 ? error.message : null);
      if (data) {
        setProduct(data.product);
        setOptions(data.options);
        setVariants(data.variants);
      }
    } catch (error) {
      console.error('Failed to fetch variants:', error);
    } finally {
      setIsLoading(false);
    }
  }, [storeId, productId]);

  useEffect(() => {
    fetchVariants();
  }, [fetchVariants]);

  if (isLoading) {
    return (
      <AdminLayout title={t('loading')} subtitle={t('loadingSubtitle')}>
        <div className="animate-pulse space-y-6">
          <div className="h-24 bg-muted rounded-md" />
          <div className="h-64 bg-muted rounded-md" />
        </div>
      </AdminLayout>
    );
  }

  if (!product && loadError !== null) {
    return (
      <AdminLayout title={t('subtitle')}>
        <ErrorState message={loadError} onRetry={() => void fetchVariants()} />
      </AdminLayout>
    );
  }

  if (!product) {
    return (
      <AdminLayout title={t('notFoundTitle')} subtitle={t('notFoundSubtitle')}>
        <div className="text-center py-12">
          <button
            type="button"
            onClick={() => router.push(`/stores/${storeId}/products`)}
            className="text-primary hover:underline"
          >
            {t('backToProducts')}
          </button>
        </div>
      </AdminLayout>
    );
  }

  // A disabled variant is not stock (#1103) — same rule as the API's
  // effectiveInventory, so this total matches the product list and storefront.
  const totalVariantInventory = variants
    .filter(v => v.isActive !== false)
    .reduce((sum, v) => sum + v.inventory, 0);

  return (
    <AdminLayout
      title={t('title', { productName: productLabel(product, locale) })}
      subtitle={t('subtitle')}
      actions={
        <Button
          variant="outline"
          onClick={() => router.push(`/stores/${storeId}/products/${productId}`)}
        >
          <ArrowStart className="me-2" />
          {t('backToProduct')}
        </Button>
      }
    >
      <div className="rounded-md border bg-card p-6 shadow-sm mb-6">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h2 className="font-semibold text-foreground">{product.name}</h2>
            {product.nameAr && (
              <p className="text-sm text-muted-foreground" lang="ar" dir="rtl">
                {product.nameAr}
              </p>
            )}
            <p className="text-sm text-muted-foreground mt-1">
              {tSummary('basePrice', { price: formatPrice(product.price) })}
            </p>
          </div>
          <div className="text-end">
            <p className="text-sm text-muted-foreground">{tSummary('totalVariantStock')}</p>
            <p className="text-2xl font-bold text-foreground">{totalVariantInventory}</p>
          </div>
        </div>
      </div>

      <SimpleVariantsForm
        storeId={storeId}
        productId={productId}
        product={product}
        options={options}
        variants={variants}
        onSaved={fetchVariants}
      />
      {options.length >= 2 && (
        <OptionSwatchesEditor
          key={options
            .flatMap(o => o.values.map(v => `${v.id}${v.swatchHex ?? ''}${v.swatchImageUrl ?? ''}`))
            .join()}
          storeId={storeId}
          productId={productId}
          options={options}
          onSaved={fetchVariants}
        />
      )}
    </AdminLayout>
  );
}
