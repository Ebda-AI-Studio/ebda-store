'use client';

import { useEffect, useMemo, useState } from 'react';
import { Input, useToast, PlusGlyph } from '@ebda/ui';
import { Button } from '@/components/ui/Button';
import { useConfirm } from '@/hooks/useConfirm';
import {
  recommendedSizeTextForTemplate,
  type TemplateId,
  minorToDecimalString,
  DECIMAL_INPUT,
  WHOLE_INPUT,
  readMinor,
  readWhole,
  DEFAULT_THEME,
  resolveColor,
} from '@ebda/shared';
import { useT } from '@/i18n/useT';
import { ImageUpload } from '@/components/ImageUpload';
import { ColorField } from '@/components/ColorField';
import { barcodeField } from '../../../../../../../lib/product-payload';
import { apiGet, apiPost, apiPut, apiDelete } from '../../../../../../../lib/api';
import type { Option, Variant, ProductInfo } from './types';

/**
 * One-shot variants editor — the ONLY variant UI in the admin.
 *
 * Each row is one sellable variant. Columns: name (en), name (ar),
 * price, compare-at, cost, stock, image, delete. No options-vs-variants
 * distinction is exposed: behind the scenes the form ensures one option
 * exists, syncs values to rows, generates the variants, then PUTs each
 * row's pricing/stock/image.
 *
 * Multi-axis products (Size × Color, etc.) created by older flows still
 * load here — every variant is shown as a flat row with its combined
 * title locked (the simple form can't author new combinations across
 * two axes, so we stop the merchant from renaming them, but
 * price/stock/image edits and deletes still work).
 */

interface SimpleVariantsFormProps {
  storeId: string;
  productId: string;
  product: ProductInfo;
  options: Option[];
  variants: Variant[];
  /** Re-reads the variants; awaited, so Save stays off until the fresh base is in. */
  onSaved: () => void | Promise<void>;
}

interface Row {
  rowId: string;
  /** Existing variant id when this row maps to one already on the server. */
  variantId?: string;
  /** The option value this row IS (single-axis): a rename changes that value, it never replaces it. */
  valueId?: string;
  /** The option value (e.g. "4 liters"). Locked when multi-axis. */
  value: string;
  valueAr: string;
  /** Swatch for the option value (single-axis only). '' = none. */
  swatchHex: string;
  swatchImageUrl: string;
  priceMajor: string;
  compareAtMajor: string;
  costMajor: string;
  inventory: string;
  /** The stock the server had when this row was loaded: a stock edit is sent as a change against it, never a blind total. */
  inventoryLoaded: number | null;
  /** The merchant typed in the stock field since it was shown (retyping the first number after a conflict counts). */
  stockTouched: boolean;
  /** After a refused stock change (STOCK_CHANGED): the live stock, shown beside the typed number until the merchant decides. */
  liveStock: number | null;
  imageUrl: string;
  /** BARCODE-1: typed code, and what was loaded (so an unchanged value is never re-sent). */
  barcode: string;
  barcodeLoaded: string;
}

function newRowId(): string {
  return `r${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
}

function minorToMajor(piastres: number | null): string {
  return piastres !== null ? minorToDecimalString(piastres) : '';
}

function rowFromVariant(variant: Variant, primaryOption: Option | null, multiAxis: boolean): Row {
  const primaryOptionId = primaryOption?.id ?? null;
  const ov = primaryOptionId
    ? variant.optionValues.find(v => v.optionId === primaryOptionId)
    : variant.optionValues[0];
  // Multi-axis variants have a combined title like "Small / Red". The
  // simple form locks this column, so use the variant title as the
  // display value (and skip the Arabic field — there's no clean
  // single-axis Arabic equivalent for a multi-axis combo).
  const value = multiAxis ? variant.title : (ov?.value ?? '');
  const valueAr = multiAxis ? (variant.titleAr ?? '') : (ov?.valueAr ?? '');
  const stored = ov ? primaryOption?.values.find(v => v.id === ov.valueId) : undefined;
  return {
    rowId: variant.id,
    variantId: variant.id,
    valueId: multiAxis ? undefined : ov?.valueId,
    value,
    valueAr,
    swatchHex: multiAxis ? '' : (stored?.swatchHex ?? ''),
    swatchImageUrl: multiAxis ? '' : (stored?.swatchImageUrl ?? ''),
    priceMajor: minorToMajor(variant.price),
    compareAtMajor: minorToMajor(variant.compareAtPrice),
    costMajor: minorToMajor(variant.costPrice),
    // a product may legitimately stand below zero (backorder): the seen number is kept as it is
    inventory: String(variant.inventory ?? 0),
    inventoryLoaded: variant.inventory ?? 0,
    stockTouched: false,
    liveStock: null,
    imageUrl: variant.imageUrl ?? '',
    barcode: variant.barcode ?? '',
    barcodeLoaded: variant.barcode ?? '',
  };
}

function emptyRow(): Row {
  return {
    rowId: newRowId(),
    value: '',
    valueAr: '',
    swatchHex: '',
    swatchImageUrl: '',
    priceMajor: '',
    compareAtMajor: '',
    costMajor: '',
    inventory: '0',
    inventoryLoaded: null,
    stockTouched: false,
    liveStock: null,
    imageUrl: '',
    barcode: '',
    barcodeLoaded: '',
  };
}

/** A typed price as piastres; empty = null (the size follows the product). Unreadable text never gets here: it is refused first. */
function majorInputToMinor(input: string): number | null {
  const r = readMinor(input);
  return r.kind === 'ok' ? r.value : null;
}

/** A typed stock; empty reads as 0 as it always did, unreadable text is NaN and is refused. */
function stockInput(input: string): number {
  const r = readWhole(input, { negative: true });
  return r.kind === 'ok' ? r.value : r.kind === 'empty' ? 0 : Number.NaN;
}

/**
 * The stored option value each row is, in the order the writes can go: a row that takes a name another row is leaving
 * goes after it (the name is unique). `null` when names are swapped, which no order can save.
 */
function orderedWrites<V extends { id: string; value: string }>(populated: Row[], values: V[]) {
  const byId = new Map(values.map(v => [v.id, v]));
  const claimed = new Set(
    populated.flatMap(r => (r.valueId && byId.has(r.valueId) ? [r.valueId] : []))
  );
  const key = (text: string) => text.trim().toLowerCase();
  let pending = populated.map(row => {
    let stored = row.valueId ? byId.get(row.valueId) : undefined;
    if (!stored) {
      stored = values.find(v => !claimed.has(v.id) && key(v.value) === key(row.value));
      if (stored) claimed.add(stored.id);
    }
    return { row, stored };
  });
  const ordered: typeof pending = [];
  while (pending.length > 0) {
    const held = new Set(
      pending.flatMap(p =>
        p.stored && key(p.stored.value) !== key(p.row.value) ? [key(p.stored.value)] : []
      )
    );
    const next = pending.find(p => !held.has(key(p.row.value)));
    if (!next) return null;
    ordered.push(next);
    pending = pending.filter(p => p !== next);
  }
  return ordered;
}

export function SimpleVariantsForm({
  storeId,
  productId,
  product,
  options,
  variants,
  onSaved,
}: SimpleVariantsFormProps) {
  const t = useT('products.variants.simpleForm');
  const tEdit = useT('products.edit.sizes');
  const { success: toastSuccess, error: toastError } = useToast();
  const askConfirm = useConfirm();

  const primaryOption = options[0] ?? null;
  // Multi-axis: 2+ option axes (Size × Color etc.). Locks the name
  // columns since the simple table can't author cross-axis combos.
  const multiAxis = options.length >= 2;

  const [rows, setRows] = useState<Row[]>(() => {
    if (variants.length === 0) {
      return [emptyRow(), emptyRow()];
    }
    return variants.map(v => rowFromVariant(v, primaryOption, multiAxis));
  });
  const [saving, setSaving] = useState(false);
  /** Template of the store — used to show per-theme recommended upload sizes. */
  const [storeTemplate, setStoreTemplate] = useState<TemplateId | undefined>();

  useEffect(() => {
    if (!storeId) return;
    apiGet<{ store: { template?: TemplateId } }>(`/api/v1/admin/stores/${storeId}`)
      .then(({ data }) => {
        if (data?.store?.template) setStoreTemplate(data.store.template);
      })
      .catch(() => {
        // non-critical — falls back to base recommended size
      });
  }, [storeId]);
  // Per-row delete in-flight set. Without this a rapid double-click on
  // the row's delete button fires two DELETE requests against the same
  // variantId — the first succeeds, the second returns 404 ("Variant
  // not found") and surfaces an error toast for what was actually a
  // successful operation.
  const [deletingRows, setDeletingRows] = useState<Set<string>>(new Set());

  // Re-hydrate when the upstream variant list changes (after a save
  // round-trip). Preserves in-flight edits via row id matching.
  useEffect(() => {
    if (variants.length === 0) return;
    setRows(prev => {
      const existingByVariantId = new Map(
        prev.filter(r => r.variantId).map(r => [r.variantId!, r] as const)
      );
      // A number the merchant typed is never replaced by a refetch (a delete of another size, a failed save): only a stock they
      // did not touch takes the server's number. An edited stock keeps the number the merchant SAW as its base, so the server
      // can still refuse it; when the live stock moved meanwhile it is shown beside the typed one.
      return variants.map(v => {
        const kept = existingByVariantId.get(v.id);
        if (!kept) return rowFromVariant(v, primaryOption, multiAxis);
        const stock = v.inventory ?? 0;
        const typed = stockInput(kept.inventory);
        const edited =
          kept.inventoryLoaded !== null &&
          Number.isFinite(typed) &&
          (typed !== kept.inventoryLoaded || (kept.liveStock !== null && kept.stockTouched));
        // The server already holds the typed number (a save whose answer got lost): nothing is left to save.
        if (!edited || typed === stock)
          return {
            ...kept,
            inventory: String(stock),
            inventoryLoaded: stock,
            stockTouched: false,
            liveStock: null,
          };
        return {
          ...kept,
          liveStock: stock !== kept.inventoryLoaded ? stock : kept.liveStock,
        };
      });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [variants]);

  function updateRow(rowId: string, patch: Partial<Row>) {
    setRows(prev => prev.map(r => (r.rowId === rowId ? { ...r, ...patch } : r)));
  }

  /** Taking a picture off a variant asks first (it was one tap, and a slip lost the picture until the next reload). */
  const confirmImageRemoval = () =>
    askConfirm({
      object: t('removeImageDialog.object'),
      consequence: t('removeImageDialog.consequence'),
      confirmLabel: t('removeImageDialog.confirmLabel'),
    });

  async function removeRow(rowId: string) {
    const target = rows.find(r => r.rowId === rowId);
    if (!target) return;
    // Re-entrancy guard. The user can mash the delete button before
    // the server has acknowledged the first DELETE; the second call
    // would 404 because the variant is already gone. Skip silently.
    if (deletingRows.has(rowId)) return;

    // Existing variant: delete on the server immediately so the row
    // doesn't reappear after a save round-trip.
    if (target.variantId) {
      const ok = await askConfirm({
        object: t('deleteDialog.object', { name: target.value || target.variantId }),
        consequence: t('deleteDialog.consequence'),
        confirmLabel: t('deleteDialog.confirmLabel'),
      });
      if (!ok) return;
      setDeletingRows(prev => new Set(prev).add(rowId));
      // Optimistically remove the row from the visible list so a
      // double-click can't re-target it.
      setRows(prev => (prev.length > 1 ? prev.filter(r => r.rowId !== rowId) : prev));
      const { error } = await apiDelete(
        `/api/v1/stores/${storeId}/products/${productId}/variants/${target.variantId}`
      );
      // 404 here means the variant was already deleted (concurrent
      // tab, prior click that finished after we showed the row, …).
      // Treat as success — the desired end state is reached.
      const treatAsSuccess = !error || error.code === 'NOT_FOUND' || error.status === 404;
      if (!treatAsSuccess) {
        toastError(t('saveFailedTitle'), error.message);
        // Roll back the optimistic removal so the merchant can retry.
        setRows(prev => [...prev, target]);
      }
      setDeletingRows(prev => {
        const next = new Set(prev);
        next.delete(rowId);
        return next;
      });
      onSaved();
      return;
    }
    // Local-only row: just drop it.
    setRows(prev => (prev.length > 1 ? prev.filter(r => r.rowId !== rowId) : prev));
  }

  function addRow() {
    setRows(prev => [...prev, emptyRow()]);
  }

  // Validation summary — shown next to Save so the merchant sees why
  // the click is disabled. Skipped entirely in multi-axis mode (names
  // are server-managed there).
  const validationError = useMemo(() => {
    const populated = multiAxis ? rows.filter(r => r.variantId) : rows.filter(r => r.value.trim());
    if (populated.length === 0) return t('errorNoRows');
    if (!multiAxis) {
      // A saved size whose name was cleared would otherwise count as removed: its variant and stock would be deleted.
      // (a variant that never had a size name has no `valueId` and does not block)
      if (rows.some(r => r.valueId && !r.value.trim())) return t('errorNameRequired');
      const seen = new Set<string>();
      for (const r of populated) {
        const key = r.value.trim().toLowerCase();
        if (seen.has(key)) return t('errorDuplicate', { name: r.value.trim() });
        seen.add(key);
      }
      if (!orderedWrites(populated, primaryOption?.values ?? [])) return t('errorNameSwap');
    }
    for (const r of populated) {
      // An empty price is valid: the size then follows the product's price (null, never 0).
      // Price, compare-at and cost: only a truly empty field is empty; unreadable text ("abc", "1,50") is refused.
      for (const text of [r.priceMajor, r.compareAtMajor, r.costMajor]) {
        if (text.trim() !== '' && readMinor(text).kind !== 'ok')
          return t('errorPriceInvalid', { name: r.value.trim() || '—' });
      }
      const typedStock = stockInput(r.inventory);
      if (!Number.isFinite(typedStock) || (typedStock < 0 && typedStock !== r.inventoryLoaded))
        return tEdit('stockInvalid', { name: r.value.trim() || '—' });
    }
    return null;
  }, [rows, t, tEdit, multiAxis, primaryOption]);

  async function patchVariant(variantId: string, row: Row): Promise<boolean> {
    const typedStock = stockInput(row.inventory);
    // Stock goes only when the merchant changed it (or typed the first number again after a conflict), against the number
    // they looked at; a new size has no seen number and gets its typed stock as it is.
    const stockChanged =
      row.inventoryLoaded === null ||
      typedStock !== row.inventoryLoaded ||
      (row.liveStock !== null && row.stockTouched);
    const expected =
      row.inventoryLoaded !== null && typedStock === row.inventoryLoaded && row.liveStock !== null
        ? row.liveStock
        : row.inventoryLoaded;
    const { error } = await apiPut(
      `/api/v1/stores/${storeId}/products/${productId}/variants/${variantId}`,
      {
        price: majorInputToMinor(row.priceMajor),
        compareAtPrice: majorInputToMinor(row.compareAtMajor),
        costPrice: majorInputToMinor(row.costMajor),
        ...(stockChanged
          ? { inventory: typedStock, ...(expected !== null ? { expectedInventory: expected } : {}) }
          : {}),
        imageUrl: row.imageUrl || null,
        ...barcodeField(row.barcode, row.barcodeLoaded, 'update'),
      }
    );
    // A refused barcode (in use / invalid) is the merchant's to fix: say why instead of a bare "partial failure".
    if (error?.code.startsWith('BARCODE_')) toastError(t('saveFailedTitle'), error.message);
    if (error?.code === 'STOCK_CHANGED') {
      // The stock moved since the page opened (a sale): the row keeps what the merchant typed and shows the live number.
      const live = (error.details as { current?: unknown } | undefined)?.current;
      updateRow(row.rowId, { liveStock: typeof live === 'number' ? live : null });
      toastError(t('saveFailedTitle'), tEdit('stockChanged', { names: row.value || row.rowId }));
    }
    // Saved: the stock the server holds IS the typed number now, so the row is no longer an unsaved edit.
    if (!error && stockChanged)
      updateRow(row.rowId, { inventoryLoaded: typedStock, liveStock: null, stockTouched: false });
    return !error;
  }

  async function handleSave() {
    if (validationError) {
      toastError(t('saveBlockedTitle'), validationError);
      return;
    }
    setSaving(true);
    try {
      // Multi-axis: only patch existing variants (name editing is locked
      // since we can't author cross-axis combos here).
      if (multiAxis) {
        const populated = rows.filter(r => r.variantId);
        let failed = 0;
        await Promise.all(
          populated.map(async row => {
            const ok = await patchVariant(row.variantId!, row);
            if (!ok) failed++;
          })
        );
        if (failed === 0) {
          toastSuccess(t('savedTitle'), t('savedDescription', { count: populated.length }));
        } else {
          toastError(
            t('partialFailTitle'),
            t('partialFailDescription', { failed, total: populated.length })
          );
        }
        await onSaved();
        return;
      }

      const populated = rows.filter(r => r.value.trim());

      // A removed size the server kept is still on sale, so it counts as not saved.
      let notRemoved = 0;

      // 1. Ensure exactly one option exists. Create when missing.
      let optionId = primaryOption?.id ?? null;
      if (!optionId) {
        const { data: optionRes, error: optionErr } = await apiPost<{
          option: { id: string };
        }>(`/api/v1/stores/${storeId}/products/${productId}/options`, {
          name: t('defaultOptionName'),
          // Leave nameAr blank so the Arabic storefront derives the axis label
          // smartly from the values (weight → الوزن, volume → الحجم, size →
          // المقاس). Stamping a generic "متغير" here surfaced it verbatim on the
          // PDP. See apps/web/src/lib/option-localization.ts.
          nameAr: undefined,
          values: populated.map(r => ({
            value: r.value.trim(),
            valueAr: r.valueAr.trim() || undefined,
            swatchHex: r.swatchHex || undefined,
            swatchImageUrl: r.swatchImageUrl || undefined,
          })),
        });
        if (optionErr || !optionRes?.option?.id) {
          toastError(t('saveFailedTitle'), optionErr?.message ?? '');
          return;
        }
        optionId = optionRes.option.id;
      } else {
        // 2. Diff, by the value a row already is: a rename updates that value (its variant, stock and barcode stay), only a
        // value no row holds any more is removed. Nothing is removed when a write before it was refused.
        const values = primaryOption?.values ?? [];
        const writes = orderedWrites(populated, values) ?? [];
        const claimed = new Set(writes.flatMap(w => (w.stored ? [w.stored.id] : [])));
        const valuesUrl = `/api/v1/stores/${storeId}/products/${productId}/option-values`;
        for (const { row: r, stored } of writes) {
          const name = r.value.trim();
          let refused: { message: string } | null | undefined;
          if (!stored) {
            ({ error: refused } = await apiPost(
              `/api/v1/stores/${storeId}/products/${productId}/options/${optionId}/values`,
              {
                value: name,
                valueAr: r.valueAr.trim() || undefined,
                swatchHex: r.swatchHex || undefined,
                swatchImageUrl: r.swatchImageUrl || undefined,
              }
            ));
          } else {
            // Only what changed (null clears).
            const changes = {
              ...(stored.value !== name ? { value: name } : {}),
              ...((stored.valueAr ?? '') !== r.valueAr.trim()
                ? { valueAr: r.valueAr.trim() || null }
                : {}),
              ...((stored.swatchHex ?? '') !== r.swatchHex ||
              (stored.swatchImageUrl ?? '') !== r.swatchImageUrl
                ? {
                    swatchHex: r.swatchHex || null,
                    swatchImageUrl: r.swatchImageUrl || null,
                  }
                : {}),
            };
            if (Object.keys(changes).length > 0)
              ({ error: refused } = await apiPut(`${valuesUrl}/${stored.id}`, changes));
          }
          if (refused) {
            toastError(t('saveFailedTitle'), refused.message);
            await onSaved();
            return;
          }
        }
        for (const v of values) {
          if (claimed.has(v.id)) continue;
          const { error: removeErr } = await apiDelete(`${valuesUrl}/${v.id}`);
          if (removeErr) notRemoved++;
        }
      }

      // 3. Generate any missing variant rows.
      await apiPost(`/api/v1/stores/${storeId}/products/${productId}/variants/generate`);

      // 4. Re-fetch so we know the IDs to update. Match row → variant
      //    by the option value text we just created.
      const { data: refreshed } = await apiGet<{
        product: ProductInfo;
        options: Option[];
        variants: Variant[];
      }>(`/api/v1/stores/${storeId}/products/${productId}/variants`);
      const freshVariants: Variant[] = refreshed?.variants ?? [];

      const valueToVariant = new Map<string, Variant>();
      for (const v of freshVariants) {
        const ov = v.optionValues.find(o => o.optionId === optionId);
        if (ov) valueToVariant.set(ov.value.trim().toLowerCase(), v);
      }
      let failed = notRemoved;
      await Promise.all(
        populated.map(async row => {
          const v =
            freshVariants.find(x => x.id === row.variantId) ??
            valueToVariant.get(row.value.trim().toLowerCase());
          if (!v) {
            failed++;
            return;
          }
          const ok = await patchVariant(v.id, row);
          if (!ok) failed++;
        })
      );

      if (failed === 0) {
        toastSuccess(t('savedTitle'), t('savedDescription', { count: populated.length }));
      } else {
        toastError(
          t('partialFailTitle'),
          t('partialFailDescription', { failed, total: populated.length + notRemoved })
        );
      }
      await onSaved();
    } catch (err) {
      console.error('Failed to save variants:', err);
      toastError(t('saveFailedTitle'), err instanceof Error ? err.message : '');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="rounded-md border bg-card p-5 shadow-sm">
      <div className="mb-4">
        <h2 className="text-lg font-semibold text-foreground">{t('title')}</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {multiAxis ? t('descriptionMultiAxis') : t('description')}
        </p>
      </div>

      <div className="space-y-3">
        {rows.map((row, idx) => {
          // Every row repeated its 6 column labels in full — visually a
          // wall of "Name / Name (Arabic) / Price / Compare-at / Cost /
          // Stock" text before every single variant, all after the first
          // row said it once already. The label stays for the input's
          // accessible name (still `htmlFor`-linked, screen readers still
          // read it per row) — only the SIGHTED repetition goes, via
          // `sr-only` on every row after the first. On a phone the fields stack, so there is no column
          // above to read the name from: every row keeps its labels there.
          const labelClass = `mb-1 block text-xs font-medium text-muted-foreground${idx === 0 ? '' : ' sm:sr-only'}`;
          return (
            <div key={row.rowId} className="rounded-lg border border-border bg-background p-3">
              <div className="grid gap-2 sm:grid-cols-2">
                <div>
                  <label htmlFor={`variant-name-${row.rowId}`} className={labelClass}>
                    {t('colName')}
                  </label>
                  <Input
                    id={`variant-name-${row.rowId}`}
                    value={row.value}
                    onChange={e => updateRow(row.rowId, { value: e.target.value })}
                    placeholder={t('namePlaceholder')}
                    disabled={multiAxis}
                  />
                </div>
                <div>
                  <label htmlFor={`variant-name-ar-${row.rowId}`} className={labelClass}>
                    {t('colNameAr')}
                  </label>
                  <Input
                    id={`variant-name-ar-${row.rowId}`}
                    value={row.valueAr}
                    onChange={e => updateRow(row.rowId, { valueAr: e.target.value })}
                    placeholder={t('nameArPlaceholder')}
                    dir="rtl"
                    lang="ar"
                    disabled={multiAxis}
                  />
                </div>
              </div>

              {!multiAxis && (
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  <ColorField
                    label={t('colSwatchColor')}
                    value={row.swatchHex || undefined}
                    theme={DEFAULT_THEME}
                    showContrastPreview={false}
                    onChange={c => {
                      // A swatch is a concrete hex, never a theme token.
                      const hex = c.startsWith('#') ? c : resolveColor(c, DEFAULT_THEME);
                      if (!c) updateRow(row.rowId, { swatchHex: '' });
                      else if (hex && /^#[0-9a-fA-F]{6}$/.test(hex))
                        updateRow(row.rowId, { swatchHex: hex.toLowerCase() });
                    }}
                  />
                  <div>
                    <span className={labelClass}>{t('colSwatchImage')}</span>
                    <ImageUpload
                      value={row.swatchImageUrl || undefined}
                      onUpload={url => updateRow(row.rowId, { swatchImageUrl: url })}
                      confirmRemove={confirmImageRemoval}
                      onRemove={() => updateRow(row.rowId, { swatchImageUrl: '' })}
                      folder="products"
                      storeId={storeId}
                    />
                  </div>
                </div>
              )}

              {/* Its own line: 13 digits do not fit the price columns. No column above it, so the label always shows. */}
              <div className="mt-2 sm:max-w-xs">
                <label
                  htmlFor={`variant-barcode-${row.rowId}`}
                  className="mb-1 block text-sm font-medium text-muted-foreground"
                >
                  {t('colBarcode')}
                </label>
                <Input
                  id={`variant-barcode-${row.rowId}`}
                  dir="ltr"
                  autoComplete="off"
                  maxLength={100}
                  value={row.barcode}
                  onChange={e => updateRow(row.rowId, { barcode: e.target.value })}
                />
              </div>

              <div className="mt-2 grid gap-2 sm:grid-cols-[1fr_1fr_1fr_1fr_120px_auto]">
                <div>
                  <label htmlFor={`variant-price-${row.rowId}`} className={labelClass}>
                    {t('colPrice')}
                  </label>
                  <Input
                    id={`variant-price-${row.rowId}`}
                    {...DECIMAL_INPUT}
                    value={row.priceMajor}
                    onChange={e => updateRow(row.rowId, { priceMajor: e.target.value })}
                    placeholder={minorToMajor(product.price)}
                  />
                  {!row.priceMajor.trim() && (
                    <p className="mt-1 text-sm text-muted-foreground">
                      {tEdit('followsProductPrice', { price: minorToMajor(product.price) })}
                    </p>
                  )}
                </div>
                <div>
                  <label htmlFor={`variant-compare-at-${row.rowId}`} className={labelClass}>
                    {t('colCompareAt')}
                  </label>
                  <Input
                    id={`variant-compare-at-${row.rowId}`}
                    {...DECIMAL_INPUT}
                    value={row.compareAtMajor}
                    onChange={e => updateRow(row.rowId, { compareAtMajor: e.target.value })}
                    placeholder="—"
                  />
                </div>
                <div>
                  <label htmlFor={`variant-cost-${row.rowId}`} className={labelClass}>
                    {t('colCost')}
                  </label>
                  <Input
                    id={`variant-cost-${row.rowId}`}
                    {...DECIMAL_INPUT}
                    value={row.costMajor}
                    onChange={e => updateRow(row.rowId, { costMajor: e.target.value })}
                    placeholder="—"
                  />
                </div>
                <div>
                  <label htmlFor={`variant-stock-${row.rowId}`} className={labelClass}>
                    {t('colStock')}
                  </label>
                  <Input
                    id={`variant-stock-${row.rowId}`}
                    {...WHOLE_INPUT}
                    value={row.inventory}
                    onChange={e =>
                      updateRow(row.rowId, { inventory: e.target.value, stockTouched: true })
                    }
                  />
                  {row.liveStock !== null && (
                    <div className="mt-2 space-y-2" role="alert">
                      <p className="text-sm font-medium text-destructive-ink">
                        {tEdit('conflictNow', { count: row.liveStock })}
                      </p>
                      <div className="flex flex-wrap gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() =>
                            updateRow(row.rowId, {
                              inventoryLoaded: row.liveStock,
                              liveStock: null,
                            })
                          }
                        >
                          {tEdit('keepMine')}
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() =>
                            updateRow(row.rowId, {
                              inventory: String(row.liveStock),
                              inventoryLoaded: row.liveStock,
                              liveStock: null,
                              stockTouched: false,
                            })
                          }
                        >
                          {tEdit('useCurrent')}
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
                <div>
                  <span className={labelClass}>{t('colImage')}</span>
                  <ImageUpload
                    value={row.imageUrl || undefined}
                    onUpload={url => updateRow(row.rowId, { imageUrl: url })}
                    confirmRemove={confirmImageRemoval}
                    onRemove={() => updateRow(row.rowId, { imageUrl: '' })}
                    folder="products"
                    storeId={storeId}
                    recommendedSizeHint={recommendedSizeTextForTemplate(
                      'productPrimary',
                      storeTemplate
                    )}
                  />
                </div>
                <div className="flex items-end justify-end pb-1">
                  <Button
                    type="button"
                    onClick={() => removeRow(row.rowId)}
                    disabled={rows.length === 1 && !row.variantId}
                    aria-label={t('removeRow')}
                    variant="link"
                    className="text-destructive-ink"
                  >
                    {t('removeRow')}
                  </Button>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        {!multiAxis ? (
          <Button variant="outline" onClick={addRow} disabled={saving}>
            <PlusGlyph /> {t('addRow')}
          </Button>
        ) : (
          <p className="text-xs text-muted-foreground">{t('multiAxisLockNote')}</p>
        )}
        <div className="flex items-center gap-3">
          {validationError && !saving && (
            <p className="text-xs text-destructive-ink">{validationError}</p>
          )}
          <Button onClick={handleSave} disabled={saving || !!validationError}>
            {saving ? t('saving') : t('save')}
          </Button>
        </div>
      </div>

      {product.sku && (
        <p className="mt-3 text-xs text-muted-foreground">
          {t('parentSkuNote', { sku: product.sku })}
        </p>
      )}
    </div>
  );
}
