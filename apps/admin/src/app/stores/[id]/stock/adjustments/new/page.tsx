'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { AdminLayout } from '@/components/AdminLayout';
import { HelpTip } from '@/components/HelpTip';
import { DataTable, type DataTableColumn } from '@/components/mobile/DataTable';
import { useLocale } from 'next-intl';
import { productLabel } from '@/lib/product-label';
import { useT } from '@/i18n/useT';
import { Button } from '@/components/ui/Button';
import { ErrorState } from '@/components/ErrorState';
import Link from 'next/link';
import { useConfirm } from '@/hooks/useConfirm';
import { apiGet, apiPost } from '@/lib/api';
import { parseStockAdjustCsv, generateStockAdjustCsvTemplate } from '@ebda/shared';
import type { StockAdjustParseResult, StockAdjustParsedRow } from '@ebda/shared';
import { SignedNumber } from '@ebda/ui';
import { FIELD_CLASSES, TEXTAREA_CLASSES } from '@/components/ui/tokens';

// ─── Types ────────────────────────────────────────────────────────────────────

interface ProductOption {
  id: string;
  name: string;
  nameAr?: string | null;
  sku: string | null;
  /** the stock the list showed when the page loaded: sent with a line so a sale since then refuses the line */
  inventory?: number;
}

interface ProductsResponse {
  products: ProductOption[];
  meta: { total: number };
}

interface VariantOption {
  id: string;
  title: string | null;
  sku: string | null;
  inventory: number;
}

interface ItemDraft {
  productId: string;
  variantId?: string;
  newQty: string;
}

interface AdjustmentCreated {
  id: string;
  adjustmentNumber: string;
  status: string;
}

interface CsvImportResult {
  adjustmentId: string;
  adjustmentNumber: string;
  posted: boolean;
  totalRows: number;
  importedRows: number;
  skippedRows: number;
  errors?: Record<number, string[]>;
  /** True when the server answered a retry with the first import's result (#226). */
  replayed?: boolean;
}

/**
 * One idempotency key per loaded file (#226). A double-click or a network
 * retry re-sends the same key and the server replays the first import instead
 * of posting the stock and GL movement twice; loading a file (even the same
 * one again) mints a new key, so a deliberate re-import still works.
 */
function newImportKey(): string {
  return crypto.randomUUID();
}

type TabMode = 'manual' | 'csv';

// ─── Constants ────────────────────────────────────────────────────────────────

const ADJUSTMENT_TYPES = [
  'cycle_count',
  'damage',
  'theft',
  'loss',
  'write_off',
  'found',
  'return_to_supplier',
] as const;

const EMPTY_ITEM: ItemDraft = { productId: '', variantId: '', newQty: '' };

// ─── CSV Upload Component ─────────────────────────────────────────────────────

interface CsvUploadTabProps {
  storeId: string;
  onSuccess: () => void;
}

function CsvUploadTab({ storeId, onSuccess }: CsvUploadTabProps) {
  const tNew = useT('stock.adjustments.new');
  const t = useT('stock.adjustments');

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [csvContent, setCsvContent] = useState('');
  const [selectedFileName, setSelectedFileName] = useState('');
  const [parseResult, setParseResult] = useState<StockAdjustParseResult | null>(null);
  const [type, setType] = useState<string>('cycle_count');
  const [reason, setReason] = useState('');
  const [reasonAr, setReasonAr] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [importResult, setImportResult] = useState<CsvImportResult | null>(null);
  const [importKey, setImportKey] = useState(newImportKey);
  const [error, setError] = useState<string | null>(null);

  function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setSelectedFileName(file.name);
    setImportKey(newImportKey());
    setImportResult(null);
    setError(null);
    const reader = new FileReader();
    reader.onload = event => {
      const content = event.target?.result as string;
      setCsvContent(content);
      const result = parseStockAdjustCsv(content);
      setParseResult(result);
    };
    reader.readAsText(file);
  }

  function handleClear() {
    setCsvContent('');
    setSelectedFileName('');
    setParseResult(null);
    setImportKey(newImportKey());
    setImportResult(null);
    setError(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }

  function downloadTemplate() {
    const csv = generateStockAdjustCsvTemplate();
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'stock-adjustment-template.csv';
    a.click();
    URL.revokeObjectURL(url);
  }

  async function handleSubmit() {
    if (!csvContent || !parseResult?.hasValidRows) return;
    setError(null);
    setSubmitting(true);
    try {
      // apiPost already unwraps the `{ data }` envelope, so `data` IS the
      // CsvImportResult. Reading `data.data` (#202) was always undefined: a
      // successful import showed no result panel and invited a second click.
      const { data, error: apiError } = await apiPost<CsvImportResult>(
        `/api/v1/stores/${storeId}/stock-adjustments/csv-import`,
        {
          csvContent,
          type,
          reason: reason || undefined,
          reasonAr: reasonAr || undefined,
          postImmediately: true,
          idempotencyKey: importKey,
        }
      );
      if (apiError) {
        setError(apiError.message);
        return;
      }
      if (data) {
        setImportResult(data);
      }
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSubmitting(false);
    }
  }

  const validRowCount = parseResult
    ? parseResult.rows.filter(r => !parseResult.errors[r.rowNumber]).length
    : 0;
  const errorRowCount = parseResult ? Object.keys(parseResult.errors).length : 0;

  const previewColumns: DataTableColumn<StockAdjustParsedRow>[] = parseResult
    ? [
        {
          header: '#',
          hideOnMobile: true,
          cell: row => <span className="text-muted-foreground">{row.rowNumber}</span>,
        },
        {
          header: tNew('colSku'),
          primaryOnMobile: true,
          cell: row => <span className="font-mono">{row.sku ?? '—'}</span>,
        },
        {
          header: tNew('colBarcode'),
          cell: row => <span className="font-mono">{row.barcode ?? '—'}</span>,
        },
        {
          header: tNew('colNewQty'),
          alignEnd: true,
          cell: row => (
            <span className="font-mono">{row.newQuantity !== null ? row.newQuantity : '—'}</span>
          ),
        },
        {
          header: tNew('colDelta'),
          alignEnd: true,
          cell: row => (
            <span className="font-mono">
              {row.delta !== null ? <SignedNumber value={row.delta} plus /> : '—'}
            </span>
          ),
        },
        {
          header: tNew('colReason'),
          hideOnMobile: true,
          cell: row => (
            <span className="truncate max-w-32 block" title={row.reason ?? undefined}>
              {row.reason ?? '—'}
            </span>
          ),
        },
        {
          header: tNew('colStatus'),
          mobileBadge: true,
          cell: row => {
            const rowErrors = parseResult.errors[row.rowNumber];
            const isError = Boolean(rowErrors?.length);
            return isError ? (
              <span className="text-destructive-ink font-medium" title={rowErrors?.join('; ')}>
                {tNew('csvStatusError')}
              </span>
            ) : (
              <span className="text-success-ink">{tNew('csvStatusOk')}</span>
            );
          },
        },
      ]
    : [];

  return (
    <div className="space-y-5">
      {/* Instructions card */}
      <div className="rounded-md border bg-info/5 p-5">
        <h3 className="font-semibold text-info-ink text-sm">{tNew('csvHelpTitle')}</h3>
        <ol className="mt-2 list-decimal list-inside space-y-1 text-sm text-info-ink">
          <li>{tNew('csvHelpStep1')}</li>
          <li>{tNew.rich('csvHelpStep2', { b: chunks => <strong>{chunks}</strong> })}</li>
          <li>{tNew.rich('csvHelpStep3', { b: chunks => <strong>{chunks}</strong> })}</li>
          <li>{tNew('csvHelpStep4')}</li>
        </ol>
        <Button
          type="button"
          onClick={downloadTemplate}
          variant="outline"
          size="sm"
          className="mt-3 gap-1.5"
        >
          <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"
            />
          </svg>
          {tNew('csvDownloadTemplate')}
        </Button>
      </div>

      {/* Adjustment type */}
      <div className="space-y-1">
        <div className="flex items-center gap-1.5">
          <span className="text-sm font-medium">{tNew('typeLabel')}</span>
          <HelpTip text={tNew('typeTip')} />
        </div>
        <select
          value={type}
          onChange={e => setType(e.target.value)}
          className={`${FIELD_CLASSES} max-w-xs`}
        >
          {ADJUSTMENT_TYPES.map(at => (
            <option key={at} value={at}>
              {t(`types.${at}`)}
            </option>
          ))}
        </select>
        {/* One-line explanation of the currently-selected type. */}
        <p className="text-xs text-muted-foreground mt-1">{t(`types.${type}_desc`)}</p>
      </div>

      {/* Reason */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <label className="space-y-1">
          <span className="text-sm font-medium">{tNew('reasonLabel')}</span>
          <textarea
            value={reason}
            onChange={e => setReason(e.target.value)}
            rows={2}
            className={`${TEXTAREA_CLASSES} resize-none`}
            placeholder={t('reasonEnPlaceholder')}
          />
        </label>
        <label className="space-y-1" dir="rtl">
          <span className="text-sm font-medium">{tNew('reasonArLabel')}</span>
          <textarea
            value={reasonAr}
            onChange={e => setReasonAr(e.target.value)}
            rows={2}
            dir="rtl"
            className={`${TEXTAREA_CLASSES} resize-none`}
            placeholder={t('reasonArPlaceholder')}
          />
        </label>
      </div>

      {/* File upload */}
      <div
        className="border-2 border-dashed rounded-md p-8 text-center hover:border-primary transition cursor-pointer"
        onClick={() => fileInputRef.current?.click()}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept=".csv,text/csv,text/plain"
          onChange={handleFileSelect}
          className="hidden"
        />
        <svg
          className="mx-auto h-10 w-10 text-muted-foreground"
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12"
          />
        </svg>
        <p className="mt-2 text-sm text-muted-foreground">
          {selectedFileName ? (
            <span className="font-medium text-foreground">{selectedFileName}</span>
          ) : (
            tNew('csvDropzoneHint')
          )}
        </p>
        {parseResult && (
          <p className="mt-1 text-xs text-muted-foreground">
            {tNew('csvParsedTotal', { count: parseResult.totalRows })}{' '}
            <span className="text-success-ink">
              {tNew('csvParsedValid', { count: validRowCount })}
            </span>
            {errorRowCount > 0 && (
              <span className="text-destructive-ink">
                {tNew('csvParsedErrors', { count: errorRowCount })}
              </span>
            )}
          </p>
        )}
      </div>

      {/* Parse preview */}
      {parseResult && parseResult.rows.length > 0 && (
        <div className="space-y-2">
          <div className="px-1 text-xs font-medium text-muted-foreground">
            {tNew('csvPreviewHeading', { count: Math.min(parseResult.rows.length, 50) })}
            {parseResult.rows.length > 50 &&
              ` ${tNew('csvPreviewOfTotal', { total: parseResult.rows.length })}`}
          </div>
          <DataTable<StockAdjustParsedRow>
            ariaLabel={tNew('csvPreviewHeading', {
              count: Math.min(parseResult.rows.length, 50),
            })}
            columns={previewColumns}
            rows={parseResult.rows.slice(0, 50)}
            rowKey={row => String(row.rowNumber)}
          />
          {/* Row-level errors */}
          {errorRowCount > 0 && (
            <div className="rounded-md border border-border p-3 bg-destructive/5">
              <p className="text-xs font-medium text-destructive-ink mb-1">
                {tNew('csvRowErrorsLabel')}
              </p>
              <ul className="text-xs text-destructive-ink space-y-0.5 max-h-36 overflow-y-auto">
                {Object.entries(parseResult.errors).map(([rn, msgs]) => (
                  <li key={rn}>
                    <span className="font-mono">{tNew('csvRowPrefix', { row: rn })}</span>{' '}
                    {(msgs as string[]).join('; ')}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {/* Import result */}
      {importResult && (
        <div className="rounded-md border border-border p-4 bg-muted/20 space-y-2">
          <p className="text-sm font-semibold text-foreground">
            {tNew('csvImportComplete', { number: importResult.adjustmentNumber })}
          </p>
          <ul className="text-sm space-y-1 text-muted-foreground">
            <li>
              {tNew('csvTotalRows')}{' '}
              <span className="text-foreground font-medium">{importResult.totalRows}</span>
            </li>
            <li>
              {tNew('csvImported')}{' '}
              <span className="text-success-ink font-medium">{importResult.importedRows}</span>
            </li>
            {importResult.skippedRows > 0 && (
              <li>
                {tNew('csvSkipped')}{' '}
                <span className="text-destructive-ink font-medium">{importResult.skippedRows}</span>
              </li>
            )}
            <li>
              {tNew('csvStatus')}{' '}
              <span className="font-medium">
                {importResult.posted ? tNew('csvStatusPosted') : tNew('csvStatusDraft')}
              </span>
            </li>
          </ul>
          {importResult.errors && Object.keys(importResult.errors).length > 0 && (
            <details className="text-xs text-destructive-ink">
              <summary className="cursor-pointer">{tNew('csvShowRowErrors')}</summary>
              <ul className="mt-1 space-y-0.5 pl-2">
                {Object.entries(importResult.errors).map(([rn, msgs]) => (
                  <li key={rn}>
                    {tNew('csvRowPrefix', { row: rn })} {(msgs as string[]).join('; ')}
                  </li>
                ))}
              </ul>
            </details>
          )}
          <Button type="button" onClick={onSuccess} variant="default" className="mt-1">
            {tNew('csvViewAllAdjustments')}
          </Button>
        </div>
      )}

      {error && (
        <div role="alert" className="text-destructive-ink text-sm">
          {error}
        </div>
      )}

      {/* Actions */}
      {!importResult && (
        <div className="flex gap-2 flex-wrap">
          <Button
            type="button"
            onClick={handleSubmit}
            disabled={submitting || !parseResult?.hasValidRows}
            variant="default"
          >
            {submitting ? tNew('csvImporting') : tNew('csvSubmit', { count: validRowCount })}
          </Button>
          {selectedFileName && (
            <Button type="button" onClick={handleClear} variant="outline">
              {tNew('csvClear')}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

// ─── Main Page ────────────────────────────────────────────────────────────────

export default function NewStockAdjustmentPage() {
  const params = useParams();
  const storeId = params?.id as string;
  const router = useRouter();
  const searchParams = useSearchParams();
  const locale = useLocale();
  const t = useT('stock.adjustments');
  const tNew = useT('stock.adjustments.new');
  const tCommon = useT('common');
  const askConfirm = useConfirm();

  // Pre-fill from query params (linked from inventory page)
  const prefillProductId = searchParams?.get('productId') ?? '';
  const prefillNewQty = searchParams?.get('newQty') ?? '';

  // Tab state: the manual form is the common job (one product, one count); CSV is the bulk path.
  const [activeTab, setActiveTab] = useState<TabMode>('manual');

  const [products, setProducts] = useState<ProductOption[]>([]);
  const [type, setType] = useState<string>('cycle_count');
  const [reason, setReason] = useState('');
  const [reasonAr, setReasonAr] = useState('');
  const [evidenceUrl, setEvidenceUrl] = useState('');
  const [items, setItems] = useState<ItemDraft[]>([
    prefillProductId ? { productId: prefillProductId, newQty: prefillNewQty } : { ...EMPTY_ITEM },
  ]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // STORE-QA-59: a product with variants keeps its stock on the variants, so
  // each line must name a variant. Rows are loaded when the product is chosen.
  const [variantsByProduct, setVariantsByProduct] = useState<Record<string, VariantOption[]>>({});
  // Products whose sizes could not be read, with the reason. Not the same as "has no sizes": such a line is not saved.
  const [variantsFailed, setVariantsFailed] = useState<Record<string, string | undefined>>({});
  const [productsError, setProductsError] = useState<string | null>(null);
  // The live stock the server named after a refused line (409 STOCK_CHANGED), by "productId:variantId". It replaces the number
  // the merchant saw, so the next save compares against what they now see.
  const [liveNow, setLiveNow] = useState<Record<string, number>>({});
  const lineKey = (productId: string, variantId?: string | null) =>
    `${productId}:${variantId ?? ''}`;

  /** The stock the merchant saw for a line (undefined when the screen never showed one: then no compare is sent). */
  function seenOf(it: ItemDraft): number | undefined {
    const live = liveNow[lineKey(it.productId, it.variantId)];
    if (live !== undefined) return live;
    if (it.variantId)
      return variantsByProduct[it.productId]?.find(v => v.id === it.variantId)?.inventory;
    return products.find(p => p.id === it.productId)?.inventory;
  }

  function itemsPayload(validItems: ItemDraft[]) {
    return validItems.map(it => {
      const seen = seenOf(it);
      return {
        productId: it.productId,
        ...(it.variantId ? { variantId: it.variantId } : {}),
        newQty: Math.max(0, parseInt(it.newQty) || 0),
        ...(seen !== undefined ? { seenQty: seen } : {}),
      };
    });
  }

  /** A refused line: show the live numbers (kept for the next save) and say which lines changed. */
  function showStockChanged(details: Record<string, unknown> | undefined): boolean {
    const lines = (details?.items ?? []) as Array<{
      productId: string;
      variantId: string | null;
      current: number;
    }>;
    if (!Array.isArray(lines) || lines.length === 0) return false;
    setLiveNow(cur => {
      const next = { ...cur };
      for (const l of lines) next[lineKey(l.productId, l.variantId)] = l.current;
      return next;
    });
    const names = lines
      .map(l => {
        const p = products.find(x => x.id === l.productId);
        const v = l.variantId
          ? variantsByProduct[l.productId]?.find(x => x.id === l.variantId)
          : undefined;
        const base = p ? productLabel(p, locale) : l.productId.slice(0, 8);
        return `${base}${v ? ` (${v.title ?? v.sku ?? ''})` : ''}: ${l.current}`;
      })
      .join(', ');
    setError(tNew('stockChanged', { names }));
    return true;
  }

  async function loadVariants(productId: string) {
    if (!productId || variantsByProduct[productId]) return;
    const { data, error: readError } = await apiGet<{ product?: { variants?: VariantOption[] } }>(
      `/api/v1/stores/${storeId}/products/${productId}`
    );
    setVariantsFailed(cur => ({ ...cur, [productId]: readError?.message }));
    if (readError) return;
    const variants = data?.product?.variants ?? [];
    setVariantsByProduct(cur => ({ ...cur, [productId]: variants }));
    // "Quick adjust" prefilled the PRODUCT's total; with sizes that is no one size's stock, so the box starts empty.
    if (variants.length > 0 && productId === prefillProductId)
      setItems(cur =>
        cur.map(it =>
          it.productId === productId && !it.variantId && it.newQty === prefillNewQty
            ? { ...it, newQty: '' }
            : it
        )
      );
  }

  useEffect(() => {
    if (prefillProductId) void loadVariants(prefillProductId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeId, prefillProductId]);

  const loadProducts = useCallback(async () => {
    if (!storeId) return;
    const { data, error: readError } = await apiGet<ProductsResponse>(
      `/api/v1/stores/${storeId}/products?limit=200`
    );
    setProductsError(readError ? readError.message : null);
    if (data) setProducts(data.products ?? []);
  }, [storeId]);

  useEffect(() => {
    void loadProducts();
  }, [loadProducts]);

  /** Why a line cannot be saved yet: its sizes were not read, or it has sizes and none is chosen. */
  function sizeProblem(lines: ItemDraft[]): string | null {
    const unread = lines.map(it => variantsFailed[it.productId]).find(m => m !== undefined);
    if (unread !== undefined) return unread;
    return lines.some(it => (variantsByProduct[it.productId]?.length ?? 0) > 0 && !it.variantId)
      ? tNew('variantRequired')
      : null;
  }

  function updateItem(i: number, patch: Partial<ItemDraft>) {
    setItems(cur => cur.map((item, idx) => (idx === i ? { ...item, ...patch } : item)));
  }

  function addItem() {
    setItems(cur => [...cur, { ...EMPTY_ITEM }]);
  }

  function removeItem(i: number) {
    setItems(cur => (cur.length <= 1 ? cur : cur.filter((_, idx) => idx !== i)));
  }

  const itemColumns: DataTableColumn<ItemDraft>[] = [
    {
      header: tNew('selectProduct'),
      primaryOnMobile: true,
      cell: (item, i) => (
        <div className="flex flex-col gap-1">
          <select
            value={item.productId}
            onChange={e => {
              updateItem(i, { productId: e.target.value, variantId: '' });
              void loadVariants(e.target.value);
            }}
            className={FIELD_CLASSES}
          >
            <option value="">— {tNew('selectProduct')} —</option>
            {products.map(p => (
              <option key={p.id} value={p.id}>
                {p.sku ? `[${p.sku}] ` : ''}
                {productLabel(p, locale)}
              </option>
            ))}
          </select>
          {variantsFailed[item.productId] !== undefined && (
            <ErrorState
              compact
              message={variantsFailed[item.productId] ?? ''}
              onRetry={() => void loadVariants(item.productId)}
            />
          )}
          {(variantsByProduct[item.productId]?.length ?? 0) > 0 && (
            <select
              value={item.variantId ?? ''}
              onChange={e => updateItem(i, { variantId: e.target.value })}
              aria-label={tNew('selectVariant')}
              className={FIELD_CLASSES}
            >
              <option value="">— {tNew('selectVariant')} —</option>
              {variantsByProduct[item.productId]!.map(v => (
                <option key={v.id} value={v.id}>
                  {v.title ?? v.sku ?? v.id.slice(0, 8)} ({v.inventory})
                </option>
              ))}
            </select>
          )}
        </div>
      ),
    },
    {
      header: tNew('newQty'),
      alignEnd: true,
      className: 'w-36',
      cell: (item, i) => (
        <>
          <input
            type="number"
            min="0"
            step="1"
            value={item.newQty}
            onChange={e => updateItem(i, { newQty: e.target.value })}
            className={`${FIELD_CLASSES} text-end font-mono`}
          />
          {liveNow[lineKey(item.productId, item.variantId)] !== undefined && (
            <p className="mt-1 text-end text-sm text-muted-foreground">
              {tNew('liveNow', {
                current: String(liveNow[lineKey(item.productId, item.variantId)]),
              })}
            </p>
          )}
        </>
      ),
    },
    {
      header: '',
      alignEnd: true,
      mobileActions: true,
      className: 'w-12 text-center',
      cell: (_item, i) => (
        <Button
          type="button"
          onClick={() => removeItem(i)}
          aria-label={tCommon('delete')}
          disabled={items.length <= 1}
          variant="link"
          size="sm"
          className="text-destructive-ink"
        >
          ✕
        </Button>
      ),
    },
  ];

  async function submitDraft() {
    setError(null);
    const validItems = items.filter(it => it.productId && it.newQty !== '');
    if (validItems.length === 0) {
      setError(tNew('itemsRequired'));
      return;
    }
    const problem = sizeProblem(validItems);
    if (problem !== null) {
      setError(problem);
      return;
    }
    setSubmitting(true);
    try {
      const payload = {
        type,
        reason: reason || undefined,
        reasonAr: reasonAr || undefined,
        evidenceUrl: evidenceUrl || undefined,
        items: itemsPayload(validItems),
      };
      const { error: apiError } = await apiPost<AdjustmentCreated>(
        `/api/v1/stores/${storeId}/stock-adjustments`,
        payload
      );
      if (apiError) {
        if (apiError.code === 'STOCK_CHANGED' && showStockChanged(apiError.details)) return;
        setError(apiError.message);
        return;
      }
      // invalidate App Router cache so the destination list re-fetches the saved row
      router.refresh();
      router.push(`/stores/${storeId}/stock/adjustments`);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSubmitting(false);
    }
  }

  async function submitPost() {
    setError(null);
    const validItems = items.filter(it => it.productId && it.newQty !== '');
    if (validItems.length === 0) {
      setError(tNew('itemsRequired'));
      return;
    }
    const problem = sizeProblem(validItems);
    if (problem !== null) {
      setError(problem);
      return;
    }
    const ok = await askConfirm({
      object: tNew('postObject', { count: validItems.length }),
      consequence: tNew('postConsequence'),
      confirmLabel: tNew('submitPost'),
      tone: 'default',
    });
    if (!ok) return;
    setSubmitting(true);
    try {
      const payload = {
        type,
        reason: reason || undefined,
        reasonAr: reasonAr || undefined,
        evidenceUrl: evidenceUrl || undefined,
        items: itemsPayload(validItems),
      };
      const { data, error: createError } = await apiPost<AdjustmentCreated>(
        `/api/v1/stores/${storeId}/stock-adjustments`,
        payload
      );
      if (createError) {
        if (createError.code === 'STOCK_CHANGED' && showStockChanged(createError.details)) return;
        setError(createError.message);
        return;
      }
      if (!data?.id) {
        setError(tNew('unexpectedResponse'));
        return;
      }
      const { error: postError } = await apiPost(
        `/api/v1/stores/${storeId}/stock-adjustments/${data.id}/post`,
        {}
      );
      if (postError) {
        setError(tNew('postFailedAfterDraft', { error: postError.message }));
        return;
      }
      // invalidate App Router cache so the destination list re-fetches the saved row
      router.refresh();
      router.push(`/stores/${storeId}/stock/adjustments`);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AdminLayout
      title={tNew('title')}
      subtitle={tNew('description')}
      parent={{ label: t('title'), href: `/stores/${storeId}/stock/adjustments` }}
    >
      <div className="page-reading space-y-5">
        {/* Tab switcher */}
        <div className="flex gap-1 rounded-lg border border-border bg-muted/30 p-1 w-fit">
          <Button
            type="button"
            onClick={() => setActiveTab('manual')}
            variant={activeTab === 'manual' ? 'soft' : 'ghost'}
            size="sm"
          >
            {tNew('tabManual')}
          </Button>
          <Button
            type="button"
            onClick={() => setActiveTab('csv')}
            variant={activeTab === 'csv' ? 'soft' : 'ghost'}
            size="sm"
          >
            {tNew('tabCsv')}
          </Button>
        </div>

        {/* CSV Import tab */}
        {activeTab === 'csv' && (
          <CsvUploadTab
            storeId={storeId}
            onSuccess={() => {
              // invalidate App Router cache so the destination list re-fetches the saved row
              router.refresh();
              router.push(`/stores/${storeId}/stock/adjustments`);
            }}
          />
        )}

        {/* Manual entry tab */}
        {activeTab === 'manual' && (
          <div className="space-y-5">
            {/* Type */}
            <div className="space-y-1">
              <div className="flex items-center gap-1.5">
                <span className="text-sm font-medium">{tNew('typeLabel')}</span>
                <HelpTip text={tNew('typeTip')} />
              </div>
              <select
                value={type}
                onChange={e => setType(e.target.value)}
                className={`${FIELD_CLASSES} max-w-xs`}
              >
                {ADJUSTMENT_TYPES.map(at => (
                  <option key={at} value={at}>
                    {t(`types.${at}`)}
                  </option>
                ))}
              </select>
              {/* One-line explanation of the currently-selected type. */}
              <p className="text-xs text-muted-foreground mt-1">{t(`types.${type}_desc`)}</p>
            </div>

            {/* Reason + ReasonAr */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <label className="space-y-1">
                <span className="text-sm font-medium">{tNew('reasonLabel')}</span>
                <textarea
                  value={reason}
                  onChange={e => setReason(e.target.value)}
                  rows={3}
                  className={`${TEXTAREA_CLASSES} resize-none`}
                  placeholder={t('reasonEnPlaceholder')}
                />
              </label>
              <label className="space-y-1" dir="rtl">
                <span className="text-sm font-medium">{tNew('reasonArLabel')}</span>
                <textarea
                  value={reasonAr}
                  onChange={e => setReasonAr(e.target.value)}
                  rows={3}
                  dir="rtl"
                  className={`${TEXTAREA_CLASSES} resize-none`}
                  placeholder={t('reasonArPlaceholder')}
                />
              </label>
            </div>

            {/* Evidence URL */}
            <label className="block space-y-1">
              <span className="text-sm font-medium">{tNew('evidenceLabel')}</span>
              <input
                type="url"
                value={evidenceUrl}
                onChange={e => setEvidenceUrl(e.target.value)}
                className={FIELD_CLASSES}
                placeholder={tNew('evidencePlaceholder')}
              />
            </label>

            {productsError !== null && (
              <ErrorState compact message={productsError} onRetry={() => void loadProducts()} />
            )}

            {/* Items table */}
            <DataTable<ItemDraft>
              ariaLabel={tNew('itemsTableLabel')}
              columns={itemColumns}
              rows={items}
              rowKey={(_it, i) => String(i)}
            />

            {/* Add product row */}
            <div>
              <Button type="button" onClick={addItem} variant="outline" size="sm">
                {tNew('addItem')}
              </Button>
            </div>

            {error && (
              <div role="alert" className="text-destructive-ink text-sm">
                {error}
              </div>
            )}

            <div className="flex items-start gap-1.5">
              <p className="text-xs text-muted-foreground">{tNew('irreversibleNote')}</p>
              <HelpTip text={tNew('glJournalTip')} />
            </div>

            {/* Create flow footer (rule 4): cancel at the start edge, draft + the irreversible primary at the end. */}
            <div className="sticky bottom-[calc(var(--bottom-chrome))] z-20 -mx-4 border-t border-border bg-card/95 px-4 py-3 backdrop-blur-md lg:-mx-6 lg:px-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <Link
                  href={`/stores/${storeId}/stock/adjustments`}
                  className="inline-flex min-h-11 items-center px-2 text-sm font-medium text-muted-foreground hover:text-foreground"
                >
                  {tNew('cancel')}
                </Link>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={submitDraft}
                    disabled={submitting}
                  >
                    {tNew('submitDraft')}
                  </Button>
                  <Button
                    type="button"
                    onClick={submitPost}
                    disabled={submitting}
                    isLoading={submitting}
                  >
                    {tNew('submitPost')}
                  </Button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </AdminLayout>
  );
}
