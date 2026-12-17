'use client';

import { useParams, usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useT } from '@/i18n/useT';
import { AdminLayout } from '../../../../components/AdminLayout';
import { BulkExportPanel } from './_components/BulkExportPanel';
import { BulkImportWizard } from './_components/BulkImportWizard';
import { BulkTabs } from './_components/BulkTabs';
import { CatalogImportPanel } from './_components/CatalogImportPanel';
import { ShopifyImportPanel } from './_components/ShopifyImportPanel';
import type { BulkTab } from './_components/types';
import { useBulkOperations } from './_hooks/useBulkOperations';
import { useRequireFeature } from '../../../../hooks/useRequireFeature';

const BULK_TABS: BulkTab[] = ['import', 'shopify', 'catalog', 'export'];

export default function BulkOperationsPage() {
  const { gate } = useRequireFeature('bulk_operations');

  const params = useParams();
  const pathname = usePathname();
  const router = useRouter();
  const storeId = params?.id as string;

  const tPage = useT('bulk.page');
  const tErrors = useT('bulk.errors');

  // The tab lives in the address (?tab=shopify), so a language switch, a reload or a shared link comes back to the same tab.
  const searchParams = useSearchParams();
  const tabParam = searchParams?.get('tab');
  const activeTab: BulkTab = BULK_TABS.includes(tabParam as BulkTab)
    ? (tabParam as BulkTab)
    : 'import';
  const setActiveTab = (tab: BulkTab) =>
    router.replace(`${pathname}?tab=${tab}`, { scroll: false });

  const {
    isImporting,
    isExporting,
    exportTruncatedAt,
    importResult,
    importProgress,
    downloadTemplate,
    importFile,
    preview,
    isPreviewing,
    previewError,
    previewFile,
    clearPreview,
    exportProducts,
    exportProductsXlsx,
    clearImportResult,
  } = useBulkOperations({
    storeId,
    networkErrorMessage: tErrors('network'),
    importFailedMessage: tErrors('importFailed'),
  });

  if (gate) return gate;

  return (
    <AdminLayout title={tPage('title')} subtitle={tPage('subtitle')}>
      <BulkTabs activeTab={activeTab} onTabChange={setActiveTab} />

      {activeTab === 'import' && (
        <BulkImportWizard
          isImporting={isImporting}
          importResult={importResult}
          importProgress={importProgress}
          onDownloadTemplate={downloadTemplate}
          preview={preview}
          isPreviewing={isPreviewing}
          previewError={previewError}
          onPreview={previewFile}
          onClearPreview={clearPreview}
          onImport={importFile}
          onClearResult={clearImportResult}
          onViewProducts={() => router.push(`/stores/${storeId}/products`)}
        />
      )}

      {activeTab === 'shopify' && <ShopifyImportPanel storeId={storeId} />}

      {activeTab === 'catalog' && <CatalogImportPanel storeId={storeId} />}

      {activeTab === 'export' && (
        <BulkExportPanel
          isExporting={isExporting}
          truncatedAt={exportTruncatedAt}
          onExport={exportProducts}
          onExportXlsx={exportProductsXlsx}
        />
      )}
    </AdminLayout>
  );
}
