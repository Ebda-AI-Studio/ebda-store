'use client';

import { useInlineFormGuard } from '@/hooks/useInlineFormGuard';
import { isVariantProduct } from '../../../../../lib/variant-product';
import { useState, useEffect } from 'react';
import { Modal, useToast } from '@ebda/ui';
import { Button } from '@/components/ui/Button';
import { useT } from '@/i18n/useT';
import { useLocale } from 'next-intl';
import { apiGet, apiPost, apiPut } from '@/lib/api';
import { ErrorState } from '@/components/ErrorState';
import { useLoad } from '@/hooks/useLoad';
import type { Product } from './types';
import { SizeConflict } from '../[productId]/edit/_components/SizeConflict';
import {
  applyStockToAll,
  buildVariantPatches,
  mergeRows,
  rebaseAfterSave,
  shownPrice,
  sizeRowFromVariant,
  validateSizes,
  type SizeRow,
} from '../[productId]/edit/_components/sizes-card-model';

import {
  DECIMAL_INPUT,
  WHOLE_INPUT,
  minorToDecimalString,
  readMinor,
  readSigned,
  readWhole,
} from '@ebda/shared';
import { FIELD_CLASSES } from '@/components/ui/tokens';
// ─── local types ─────────────────────────────────────────────────────────────

interface Category {
  id: string;
  name: string;
  nameAr?: string;
}

interface Variant {
  id: string;
  title: string;
  titleAr?: string;
  sku?: string | null;
  /** Override price; null = inherits the product price (schema: Int?). */
  price: number | null;
  compareAtPrice?: number | null;
  isActive?: boolean;
  inventory: number;
}

interface ProductWithVariants {
  id: string;
  name: string;
  nameAr?: string;
  /** The product's price (piastres): a size with no price of its own follows it. */
  priceMinor: number;
  goldPriced: boolean;
  /** The sizes of this product did not load: it is named in the window and never counted as saved. */
  failed: boolean;
  /** The sizes in the card's own row model: typed value, the number that was SEEN, live number after a refused stock. */
  rows: SizeRow[];
}

type Tristate = 'noChange' | 'on' | 'off';
type PriceMode = 'set' | 'adjustPct';
type InventoryMode = 'set' | 'adjust';

// ─── helpers ─────────────────────────────────────────────────────────────────

const VARIANT_LOAD_CAP = 25;

const TIMED_OUT = Symbol('timed out');
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p,
    new Promise<typeof TIMED_OUT>(resolve => {
      timer = setTimeout(() => resolve(TIMED_OUT), ms);
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/** How long a save may stay without an answer before the window unlocks and says so. */
const SAVE_TIMEOUT_MS = 30_000;

// ─── sub-components ──────────────────────────────────────────────────────────

interface TristateSelectProps {
  value: Tristate;
  onChange: (v: Tristate) => void;
  label: string;
  t: (key: string) => string;
}

function TristateSelect({ value, onChange, label, t }: TristateSelectProps) {
  return (
    <div className="flex items-center gap-3">
      <span className="text-sm font-medium text-foreground w-32 shrink-0">{label}</span>
      <select
        value={value}
        onChange={e => onChange(e.target.value as Tristate)}
        className={`${FIELD_CLASSES} flex-1`}
      >
        <option value="noChange">{t('massEdit.tristate.noChange')}</option>
        <option value="on">{t('massEdit.tristate.on')}</option>
        <option value="off">{t('massEdit.tristate.off')}</option>
      </select>
    </div>
  );
}

// ─── main component ──────────────────────────────────────────────────────────

interface MassEditModalProps {
  isOpen: boolean;
  onClose: () => void;
  storeId: string;
  selectedProducts: Product[];
  onSuccess: () => void;
  /** The list behind the window reloads, the window and what is typed stay (some sizes saved, some not). */
  onRefresh?: () => void;
}

export function MassEditModal({
  isOpen,
  onClose,
  storeId,
  selectedProducts,
  onSuccess,
  onRefresh,
}: MassEditModalProps) {
  const t = useT('products.list');
  const locale = useLocale();
  const { success: toastSuccess, error: toastError } = useToast();

  const [activeTab, setActiveTab] = useState<'fields' | 'variants'>('fields');

  // ── Tab A state ─────────────────────────────────────────────────────────

  const [categories, setCategories] = useState<Category[]>([]);

  const [changeStatus, setChangeStatus] = useState(false);
  const [status, setStatus] = useState<'draft' | 'active' | 'archived'>('active');

  const [changeCat, setChangeCat] = useState(false);
  const [addCategoryId, setAddCategoryId] = useState('');

  const [isFeatured, setIsFeatured] = useState<Tristate>('noChange');
  const [isNew, setIsNew] = useState<Tristate>('noChange');
  const [isBestSeller, setIsBestSeller] = useState<Tristate>('noChange');

  const [changePrice, setChangePrice] = useState(false);
  const [priceMode, setPriceMode] = useState<PriceMode>('set');
  const [priceValue, setPriceValue] = useState('');

  // Gold-rate pricing switch (B5): '' = leave alone. Its own endpoint, because it reprices under a lock.
  const [goldSwitch, setGoldSwitch] = useState<'' | 'fixed' | 'gold_rate'>('');
  const tGold = useT('goldRates.bulk');

  const [changeInventory, setChangeInventory] = useState(false);
  const [inventoryMode, setInventoryMode] = useState<InventoryMode>('set');
  const [inventoryValue, setInventoryValue] = useState('');
  // The live stock the server named after a refused product: the next save compares against it.
  const [liveSeen, setLiveSeen] = useState<Record<string, number>>({});
  useEffect(() => {
    if (!isOpen) setLiveSeen({});
  }, [isOpen]);

  const [applying, setApplying] = useState(false);

  // ── Tab B state ─────────────────────────────────────────────────────────

  const [variantProducts, setVariantProducts] = useState<ProductWithVariants[]>([]);
  const tSizes = useT('products.edit.sizes');
  // Products whose last save got no answer: their live numbers are loaded again before the next save.
  const [staleIds, setStaleIds] = useState<Set<string>>(new Set());
  // "Set all" / "add or subtract" for the stock of every size shown.
  const [sizesMode, setSizesMode] = useState<InventoryMode>('set');
  const [sizesValue, setSizesValue] = useState('');
  // The open-effect below resets every field AFTER the first open render: arm the guard only once that reset landed,
  // so the snapshot is the clean form and not what the last session left behind.
  const [armed, setArmed] = useState(false);
  useInlineFormGuard(isOpen && armed, {
    changeStatus,
    status,
    changeCat,
    addCategoryId,
    isFeatured,
    isNew,
    isBestSeller,
    changePrice,
    priceMode,
    priceValue,
    goldSwitch,
    changeInventory,
    inventoryMode,
    inventoryValue,
    variantProducts,
    sizesMode,
    sizesValue,
  });
  const [loadingVariants, setLoadingVariants] = useState(false);
  const [savingVariants, setSavingVariants] = useState(false);

  // ── derived ─────────────────────────────────────────────────────────────

  // The real variant rows (`variantCount` from the list), the column only as a
  // fallback: the same rule as the API's bulk update (W1b fix round).
  const variantSelectedProducts = selectedProducts.filter(p => isVariantProduct(p));
  const simpleSelectedProducts = selectedProducts.filter(p => !isVariantProduct(p));
  const variantProductsToLoad = variantSelectedProducts.slice(0, VARIANT_LOAD_CAP);
  const isCapped = variantSelectedProducts.length > VARIANT_LOAD_CAP;

  // ── effects ─────────────────────────────────────────────────────────────

  useEffect(() => {
    if (!isOpen) {
      setArmed(false);
      return;
    }

    // Reset tab A form
    setActiveTab('fields');
    setChangeStatus(false);
    setStatus('active');
    setChangeCat(false);
    setAddCategoryId('');
    setIsFeatured('noChange');
    setIsNew('noChange');
    setIsBestSeller('noChange');
    setChangePrice(false);
    setPriceMode('set');
    setPriceValue('');
    setChangeInventory(false);
    setInventoryMode('set');
    setInventoryValue('');
    setArmed(true);
  }, [isOpen, storeId]);

  const categoriesLoad = useLoad<{ categories: Category[] }>(
    isOpen ? `/api/v1/stores/${storeId}/categories` : null,
    data => {
      if (data?.categories) setCategories(data.categories);
    }
  );

  useEffect(() => {
    if (!isOpen || variantProductsToLoad.length === 0) return;
    setLoadingVariants(true);
    setVariantProducts([]);
    setSizesMode('set');
    setSizesValue('');
    setStaleIds(new Set());

    Promise.all(variantProductsToLoad.map(loadSizesOf))
      .then(results => setVariantProducts(results))
      .finally(() => setLoadingVariants(false));
  }, [isOpen, storeId, variantProductsToLoad.map(p => p.id).join(',')]);

  // ── handlers ────────────────────────────────────────────────────────────

  function loadSizesOf(p: Product): Promise<ProductWithVariants> {
    return apiGet<{ variants: Variant[] }>(
      `/api/v1/stores/${storeId}/products/${p.id}/variants`
    ).then(({ data, error }) => ({
      id: p.id,
      name: p.name,
      nameAr: p.nameAr,
      priceMinor: p.price,
      goldPriced: (p as { pricingMode?: string }).pricingMode === 'gold_rate',
      // a failed load is kept and named, never turned into "no sizes"
      failed: !!error || !data,
      // The real stock is kept as the number the merchant SEES (a backorder may stand below zero): a change
      // is sent against it, so a sale in between refuses that size alone.
      rows: (data?.variants ?? []).map(v => sizeRowFromVariant(v, p.price)),
    }));
  }

  async function retryFailedSizes() {
    setLoadingVariants(true);
    try {
      const failedIds = new Set(variantProducts.filter(pr => pr.failed).map(pr => pr.id));
      const again = await Promise.all(
        variantProductsToLoad.filter(p => failedIds.has(p.id)).map(loadSizesOf)
      );
      setVariantProducts(prev => prev.map(pr => again.find(a => a.id === pr.id) ?? pr));
    } finally {
      setLoadingVariants(false);
    }
  }

  // Nothing closes the window while a save runs: what is typed is never wiped or left out.
  const busy = savingVariants || applying;
  const closeWindow = () => {
    if (!busy) onClose();
  };

  async function handleApplyFields() {
    // Guard: "Add to category" is checked but no category was picked. Silently
    // dropping `addCategoryId` here would let the other checked fields save
    // while still showing a success toast — hiding the fact the category
    // change never happened.
    if (changeCat && !addCategoryId) {
      toastError(t('massEdit.toast.errorTitle'), t('massEdit.toast.categoryRequired'));
      return;
    }

    const fields: Record<string, unknown> = {};

    if (changeStatus) fields.status = status;
    if (changeCat && addCategoryId) fields.addCategoryId = addCategoryId;
    if (isFeatured !== 'noChange') fields.isFeatured = isFeatured === 'on';
    if (isNew !== 'noChange') fields.isNew = isNew === 'on';
    if (isBestSeller !== 'noChange') fields.isBestSeller = isBestSeller === 'on';

    if (changePrice && priceValue.trim() !== '') {
      // For 'set' mode EGP -> piastres through the shared reader; for adjustPct the percent. Unreadable text is refused.
      const read = priceMode === 'set' ? readMinor(priceValue) : readSigned(priceValue, 1);
      if (read.kind !== 'ok' || (priceMode === 'adjustPct' && read.value < -100)) {
        toastError(t('massEdit.toast.errorTitle'), t('massEdit.valueInvalid'));
        return;
      }
      fields.price = { mode: priceMode, value: read.value };
    }

    if (changeInventory && inventoryValue.trim() !== '') {
      const read = readWhole(inventoryValue, { negative: inventoryMode === 'adjust' });
      if (read.kind !== 'ok') {
        toastError(t('massEdit.toast.errorTitle'), t('massEdit.valueInvalid'));
        return;
      }
      fields.inventory = {
        mode: inventoryMode,
        value: read.value,
        // The stock the list showed for each product without sizes: with "set", a product that was sold since is left alone and
        // named with its live number, instead of being put back to a number the merchant never saw.
        ...(inventoryMode === 'set'
          ? {
              seen: Object.fromEntries(
                simpleSelectedProducts.map(p => [p.id, liveSeen[p.id] ?? p.inventory])
              ),
            }
          : {}),
      };
    }

    if (Object.keys(fields).length === 0 && goldSwitch === '') {
      toastError(t('massEdit.toast.errorTitle'), t('massEdit.toast.noChangesSelected'));
      return;
    }

    setApplying(true);
    try {
      if (goldSwitch !== '') {
        const gold = await apiPost<{
          switched: string[];
          skipped: { id: string; reason: string }[];
        }>(`/api/v1/stores/${storeId}/gold-rates/bulk/pricing-mode`, {
          productIds: selectedProducts.map(p => p.id),
          mode: goldSwitch,
        });
        if (gold.error) {
          toastError(t('massEdit.toast.errorTitle'), tGold('failed'));
          return;
        }
        const skippedCount = gold.data?.skipped.length ?? 0;
        if (Object.keys(fields).length === 0) {
          toastSuccess(
            t('massEdit.toast.successTitle'),
            tGold('done', { count: gold.data?.switched.length ?? 0 }) +
              (skippedCount > 0 ? ` ${tGold('skipped', { count: skippedCount })}` : '')
          );
          onSuccess();
          onClose();
          return;
        }
      }
      const { data, error } = await apiPost<{
        updated: number;
        skippedVariantProducts: number;
        stockChanged?: Array<{ productId: string; name: string; current: number }>;
      }>(`/api/v1/stores/${storeId}/products/bulk-update`, {
        productIds: selectedProducts.map(p => p.id),
        fields,
      });

      if (error || !data) {
        toastError(t('massEdit.toast.errorTitle'), t('massEdit.toast.errorDescription'));
        return;
      }

      let desc = t('massEdit.toast.successDescription', { updated: String(data.updated) });
      if (data.skippedVariantProducts > 0) {
        desc +=
          ' ' +
          t('massEdit.toast.skippedDescription', { skipped: String(data.skippedVariantProducts) });
      }
      if (data.stockChanged && data.stockChanged.length > 0) {
        // Not "saved": these products were sold since the list was opened. They keep their live stock. The window stays open
        // with the typed number; the next save compares against the live numbers named here, so the merchant chooses again.
        setLiveSeen(cur => ({
          ...cur,
          ...Object.fromEntries(data.stockChanged!.map(c => [c.productId, c.current])),
        }));
        desc +=
          ' ' +
          t('massEdit.stockChangedSome', {
            names: data.stockChanged.map(c => `${c.name}: ${c.current}`).join(', '),
          });
        toastError(t('massEdit.toast.errorTitle'), desc);
        onRefresh?.(); // the list shows the live stock; the selection and the window stay
        return;
      }
      toastSuccess(t('massEdit.toast.successTitle'), desc);
      onSuccess();
      onClose();
    } finally {
      setApplying(false);
    }
  }

  const updateRow = (productId: string, variantId: string, patch: Partial<SizeRow>) =>
    setVariantProducts(prev =>
      prev.map(pr =>
        pr.id !== productId
          ? pr
          : { ...pr, rows: pr.rows.map(r => (r.variantId === variantId ? { ...r, ...patch } : r)) }
      )
    );

  // Fills the typed stock of every size (set: the typed number; add/subtract: what the field shows now + typed).
  // Nothing is written until Save, and Save sends each size's seen number.
  function handleApplyToSizes() {
    const read = readWhole(sizesValue, { negative: sizesMode === 'adjust' });
    if (read.kind === 'empty') return;
    if (read.kind === 'invalid') {
      toastError(t('massEdit.toast.errorTitle'), t('massEdit.valueInvalid'));
      return;
    }
    const v = read.value;
    if (sizesMode === 'set' && v < 0) {
      toastError(
        t('massEdit.toast.errorTitle'),
        t('massEdit.sizesBelowZero', {
          names: variantProducts.flatMap(pr => pr.rows.map(r => r.label)).join(', '),
        })
      );
      return;
    }
    const refused: string[] = [];
    const next = variantProducts.map(pr => {
      const r = applyStockToAll(pr.rows, sizesMode, v);
      refused.push(...r.refused.map(l => `${pr.name} · ${l}`));
      return { ...pr, rows: r.rows };
    });
    setVariantProducts(next);
    if (refused.length > 0)
      toastError(
        t('massEdit.toast.errorTitle'),
        t('massEdit.sizesBelowZero', { names: refused.join(', ') })
      );
  }

  async function handleSaveVariants() {
    if (savingVariants) return;
    setSavingVariants(true);
    try {
      // A typed number that cannot be saved is named before anything is sent.
      for (const prod of variantProducts) {
        const problem = validateSizes(prod.rows, {
          sameForAll: false,
          goldPriced: prod.goldPriced,
          emptyFollows: true,
        });
        if (problem) {
          toastError(
            t('massEdit.toast.variantErrorTitle'),
            tSizes(problem.kind === 'price' ? 'priceInvalid' : 'stockInvalid', {
              name: `${prod.name} · ${problem.label}`,
            })
          );
          return;
        }
      }
      const problems: string[] = [];
      const savedNames: string[] = [];
      let sentAny = false;
      const next: ProductWithVariants[] = [];
      // A save that got no answer left those sizes unknown: their live numbers come in first, typed values stay, and a
      // size whose stock moved shows the choice (a write that did land is recognised: the server already holds the typed number).
      let current = variantProducts;
      if (staleIds.size > 0) {
        const reread = await withTimeout(
          Promise.all(variantProductsToLoad.filter(p => staleIds.has(p.id)).map(loadSizesOf)),
          SAVE_TIMEOUT_MS
        );
        if (reread === TIMED_OUT) {
          toastError(t('massEdit.toast.variantErrorTitle'), t('massEdit.sizesNoAnswer'));
          return;
        }
        const again = reread;
        current = current.map(pr => {
          const fresh = again.find(a => a.id === pr.id);
          return fresh && !fresh.failed ? { ...fresh, rows: mergeRows(pr.rows, fresh.rows) } : pr;
        });
        setVariantProducts(current);
        if (again.some(a => a.failed)) {
          toastError(t('massEdit.toast.variantErrorTitle'), t('massEdit.sizesNoAnswer'));
          return;
        }
        setStaleIds(new Set());
      }
      // A size whose stock was refused needs its answer first: sending the old seen number again can only be refused again.
      const undecided = current.flatMap(pr =>
        pr.rows.filter(r => r.liveStock !== null).map(r => `${pr.name} · ${r.label}`)
      );
      if (undecided.length > 0) {
        toastError(
          t('massEdit.toast.variantErrorTitle'),
          t('massEdit.sizesChooseFirst', { names: undecided.join(', ') })
        );
        return;
      }
      const deadline = Date.now() + SAVE_TIMEOUT_MS;
      const noAnswer = new Set<string>();
      for (const prod of current) {
        // Only what the merchant changed goes out; a size that follows the product price stays null.
        const patches = buildVariantPatches(prod.rows, {
          sameForAll: false,
          emptyFollows: true,
          productPriceMinor: prod.priceMinor,
          goldPriced: prod.goldPriced,
        });
        const label = new Map(prod.rows.map(r => [r.variantId, `${prod.name} · ${r.label}`]));
        const saved = new Set<string>();
        const live = new Map<string, number>();
        const changed: string[] = [];
        const refused: string[] = [];
        // Every size is tried: one refused size never keeps the others from being saved.
        const answered = await withTimeout(
          Promise.all(
            patches.map(p =>
              apiPut(
                `/api/v1/stores/${storeId}/products/${prod.id}/variants/${p.variantId}`,
                p.body
              )
            )
          ),
          Math.max(0, deadline - Date.now())
        );
        if (answered === TIMED_OUT) {
          // No answer: nothing here is marked saved or refused; the rows stay as typed and are re-read before the next save.
          noAnswer.add(prod.id);
          sentAny = true;
          next.push(prod);
          continue;
        }
        const results = answered;
        results.forEach(({ error }, i) => {
          const id = patches[i].variantId;
          const name = label.get(id) ?? '';
          if (!error) {
            saved.add(id);
            savedNames.push(name);
          } else if (error.code === 'STOCK_CHANGED') {
            changed.push(name);
            const cur = (error.details as { current?: unknown } | undefined)?.current;
            if (typeof cur === 'number') live.set(id, cur);
          } else {
            refused.push(`${name} (${error.message})`);
          }
        });
        if (patches.length > 0) sentAny = true;
        if (changed.length > 0)
          problems.push(tSizes('stockChanged', { names: changed.join(', ') }));
        if (refused.length > 0)
          problems.push(tSizes('notSavedNames', { names: refused.join(', ') }));
        next.push({
          ...prod,
          rows: rebaseAfterSave(prod.rows, patches, {
            saved,
            live,
            productPriceMinor: prod.priceMinor,
          }),
        });
      }
      setVariantProducts(next);
      if (noAnswer.size > 0) {
        setStaleIds(prev => new Set([...prev, ...noAnswer]));
        problems.push(t('massEdit.sizesNoAnswer'));
      }
      const missing = current.filter(pr => pr.failed).map(pr => pr.name);
      if (missing.length > 0)
        problems.push(t('massEdit.sizesNotLoaded', { names: missing.join(', ') }));
      if (!sentAny) {
        toastError(
          t('massEdit.toast.errorTitle'),
          missing.length > 0 ? problems.join(' ') : t('massEdit.toast.noChangesSelected')
        );
        return;
      }
      if (problems.length === 0) {
        // "Saved" is said only when everything was.
        toastSuccess(
          t('massEdit.toast.variantSuccessTitle'),
          t('massEdit.toast.variantSuccessDescription')
        );
        onSuccess();
        onClose();
        return;
      }
      if (savedNames.length > 0) {
        problems.push(tSizes('savedNames', { names: savedNames.join(', ') }));
        // what was saved shows in the list behind this window; the window stays for the sizes that were not
        onRefresh?.();
      }
      toastError(t('massEdit.toast.variantErrorTitle'), problems.join(' '));
    } finally {
      setSavingVariants(false);
    }
  }

  // ── render ───────────────────────────────────────────────────────────────

  const failedProducts = variantProducts.filter(pr => pr.failed);
  const modalTitle = t('massEdit.title', { count: String(selectedProducts.length) });

  return (
    <Modal isOpen={isOpen} onClose={closeWindow} title={modalTitle}>
      {/* Tabs */}
      <div className="flex border-b border-border mb-4">
        <Button
          onClick={() => setActiveTab('fields')}
          disabled={busy}
          variant={activeTab === 'fields' ? 'soft' : 'ghost'}
        >
          {t('massEdit.tabFields')}
        </Button>
        <Button
          onClick={() => setActiveTab('variants')}
          disabled={busy}
          variant={activeTab === 'variants' ? 'soft' : 'ghost'}
        >
          {t('massEdit.tabVariants')}
        </Button>
      </div>

      {/* ── TAB A: Fields ──────────────────────────────────────────────── */}
      {activeTab === 'fields' && (
        <div className="space-y-4">
          {/* Status */}
          <div className="space-y-2">
            <label className="flex items-center gap-2 text-sm font-medium text-foreground cursor-pointer">
              <input
                type="checkbox"
                checked={changeStatus}
                onChange={e => setChangeStatus(e.target.checked)}
                className="rounded-md border-border"
              />
              {t('massEdit.status')}
            </label>
            {changeStatus && (
              <select
                value={status}
                onChange={e => setStatus(e.target.value as typeof status)}
                className={FIELD_CLASSES}
              >
                <option value="active">{t('status.active')}</option>
                <option value="draft">{t('status.draft')}</option>
                <option value="archived">{t('status.archived')}</option>
              </select>
            )}
          </div>

          {/* Add to category */}
          <div className="space-y-2">
            <label className="flex items-center gap-2 text-sm font-medium text-foreground cursor-pointer">
              <input
                type="checkbox"
                checked={changeCat}
                onChange={e => setChangeCat(e.target.checked)}
                className="rounded-md border-border"
              />
              {t('massEdit.addToCategory')}
            </label>
            {changeCat && (
              <select
                value={addCategoryId}
                onChange={e => setAddCategoryId(e.target.value)}
                className={FIELD_CLASSES}
              >
                <option value="">{t('massEdit.selectCategory')}</option>
                {categories.map(c => (
                  <option key={c.id} value={c.id}>
                    {locale === 'ar' && c.nameAr ? c.nameAr : c.name}
                  </option>
                ))}
              </select>
            )}
            {changeCat && categoriesLoad.loadError && (
              <ErrorState
                compact
                message={categoriesLoad.loadError}
                onRetry={categoriesLoad.retry}
              />
            )}
          </div>

          {/* Curated flags */}
          <div className="space-y-2">
            <TristateSelect
              value={isFeatured}
              onChange={setIsFeatured}
              label={t('massEdit.isFeatured')}
              t={t}
            />
            <TristateSelect value={isNew} onChange={setIsNew} label={t('massEdit.isNew')} t={t} />
            <TristateSelect
              value={isBestSeller}
              onChange={setIsBestSeller}
              label={t('massEdit.isBestSeller')}
              t={t}
            />
          </div>

          {/* Price */}
          <div className="space-y-2">
            <label className="flex items-center gap-2 text-sm font-medium text-foreground cursor-pointer">
              <input
                type="checkbox"
                checked={changePrice}
                onChange={e => setChangePrice(e.target.checked)}
                className="rounded-md border-border"
              />
              {t('massEdit.price')}
              <span className="text-xs text-muted-foreground">{t('massEdit.simpleOnly')}</span>
            </label>
            {changePrice && (
              <div className="space-y-2 ms-6">
                <select
                  value={priceMode}
                  onChange={e => setPriceMode(e.target.value as PriceMode)}
                  className={FIELD_CLASSES}
                >
                  <option value="set">{t('massEdit.priceMode.set')}</option>
                  <option value="adjustPct">{t('massEdit.priceMode.adjustPct')}</option>
                </select>
                <input
                  {...DECIMAL_INPUT}
                  inputMode="text"
                  placeholder={
                    priceMode === 'set' ? t('massEdit.priceValue') : t('massEdit.pricePct')
                  }
                  value={priceValue}
                  onChange={e => setPriceValue(e.target.value)}
                  className={FIELD_CLASSES}
                />
              </div>
            )}
          </div>

          {/* Gold-rate pricing */}
          <div className="space-y-2">
            <label className="block text-sm font-medium text-foreground">
              {tGold('title')}
              <select
                value={goldSwitch}
                onChange={e => setGoldSwitch(e.target.value as '' | 'fixed' | 'gold_rate')}
                className={`${FIELD_CLASSES} mt-1`}
              >
                <option value="">{t('massEdit.noChange')}</option>
                <option value="gold_rate">{tGold('toGold')}</option>
                <option value="fixed">{tGold('toFixed')}</option>
              </select>
            </label>
          </div>

          {/* Inventory */}
          <div className="space-y-2">
            <label className="flex items-center gap-2 text-sm font-medium text-foreground cursor-pointer">
              <input
                type="checkbox"
                checked={changeInventory}
                onChange={e => setChangeInventory(e.target.checked)}
                className="rounded-md border-border"
              />
              {t('massEdit.inventory')}
              <span className="text-xs text-muted-foreground">{t('massEdit.simpleOnly')}</span>
            </label>
            {changeInventory && (
              <div className="space-y-2 ms-6">
                <select
                  value={inventoryMode}
                  onChange={e => setInventoryMode(e.target.value as InventoryMode)}
                  className={FIELD_CLASSES}
                >
                  <option value="set">{t('massEdit.inventoryMode.set')}</option>
                  <option value="adjust">{t('massEdit.inventoryMode.adjust')}</option>
                </select>
                <input
                  {...WHOLE_INPUT}
                  inputMode="text"
                  placeholder={t('massEdit.inventoryValue')}
                  value={inventoryValue}
                  onChange={e => setInventoryValue(e.target.value)}
                  className={FIELD_CLASSES}
                />
              </div>
            )}
          </div>

          {/* Actions */}
          <div className="flex justify-end gap-3 pt-2">
            <Button variant="outline" onClick={onClose} disabled={applying}>
              {t('massEdit.cancel')}
            </Button>
            <Button onClick={handleApplyFields} disabled={applying}>
              {applying ? t('massEdit.applying') : t('massEdit.apply')}
            </Button>
          </div>
        </div>
      )}

      {/* ── TAB B: Variants ────────────────────────────────────────────── */}
      {activeTab === 'variants' && (
        <div className="space-y-4">
          {variantSelectedProducts.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('massEdit.noVariantProducts')}</p>
          ) : (
            <>
              {simpleSelectedProducts.length > 0 && (
                <p className="text-xs text-muted-foreground">
                  {t('massEdit.simpleProductsNote', {
                    count: String(simpleSelectedProducts.length),
                  })}
                </p>
              )}
              {isCapped && (
                <p className="text-xs text-warning-ink">
                  {t('massEdit.variantCap', { cap: String(VARIANT_LOAD_CAP) })}
                </p>
              )}
              <p className="text-xs text-muted-foreground">
                {t('massEdit.variantProductsNote', {
                  count: String(Math.min(variantSelectedProducts.length, VARIANT_LOAD_CAP)),
                })}
              </p>

              {!loadingVariants && variantProducts.length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    disabled={busy}
                    value={sizesMode}
                    onChange={e => setSizesMode(e.target.value as InventoryMode)}
                    className={`${FIELD_CLASSES} w-auto`}
                  >
                    <option value="set">{t('massEdit.inventoryMode.set')}</option>
                    <option value="adjust">{t('massEdit.inventoryMode.adjust')}</option>
                  </select>
                  <input
                    {...WHOLE_INPUT}
                    inputMode="text"
                    disabled={busy}
                    placeholder={t('massEdit.inventoryValue')}
                    value={sizesValue}
                    onChange={e => setSizesValue(e.target.value)}
                    className={`${FIELD_CLASSES} w-32`}
                  />
                  <Button
                    variant="outline"
                    onClick={handleApplyToSizes}
                    disabled={busy || sizesValue === ''}
                  >
                    {t('massEdit.applyToSizes')}
                  </Button>
                  <span className="text-xs text-muted-foreground">
                    {t('massEdit.applyToSizesCovers', {
                      count: String(variantProducts.filter(pr => !pr.failed).length),
                    })}
                  </span>
                </div>
              )}

              {!loadingVariants && failedProducts.length > 0 && (
                <div className="space-y-2 rounded-md border border-border p-3" role="alert">
                  <p className="text-sm font-medium text-destructive-ink">
                    {t('massEdit.sizesNotLoaded', {
                      names: failedProducts.map(pr => pr.name).join(', '),
                    })}
                  </p>
                  <Button variant="outline" size="sm" onClick={retryFailedSizes} disabled={busy}>
                    {t('massEdit.retrySizes')}
                  </Button>
                </div>
              )}

              {loadingVariants ? (
                <div className="space-y-2">
                  {Array.from({ length: 3 }).map((_, i) => (
                    <div key={i} className="h-10 w-full force-skeleton rounded-md" />
                  ))}
                </div>
              ) : (
                <div className="max-h-[50vh] overflow-y-auto overflow-x-auto rounded-lg border border-border">
                  <table className="w-full text-sm">
                    <thead className="bg-muted/50 sticky top-0 z-10">
                      <tr>
                        <th className="px-3 py-2 text-start text-sm font-medium uppercase tracking-wide text-muted-foreground">
                          {t('massEdit.variantGridProduct')}
                        </th>
                        <th className="px-3 py-2 text-start text-sm font-medium uppercase tracking-wide text-muted-foreground">
                          {t('massEdit.variantGridVariant')}
                        </th>
                        <th className="px-3 py-2 text-start text-sm font-medium uppercase tracking-wide text-muted-foreground w-24">
                          {t('massEdit.variantGridInventory')}
                        </th>
                        <th className="px-3 py-2 text-start text-sm font-medium uppercase tracking-wide text-muted-foreground w-28">
                          {t('massEdit.variantGridPrice')}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {variantProducts.map(prod => {
                        const patches = buildVariantPatches(prod.rows, {
                          sameForAll: false,
                          emptyFollows: true,
                          productPriceMinor: prod.priceMinor,
                          goldPriced: prod.goldPriced,
                        });
                        return prod.rows.map((r, vi) => (
                          <tr key={r.variantId} className="hover:bg-muted/30 transition-colors">
                            <td className="px-3 py-2 text-foreground font-medium">
                              {vi === 0 ? prod.name : ''}
                            </td>
                            <td className="px-3 py-2 text-muted-foreground">
                              {r.label}
                              {!r.isActive && (
                                <span className="ms-2 rounded-md border border-border px-1.5 py-0.5 text-sm font-normal">
                                  {tSizes('off')}
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-2">
                              <input
                                {...WHOLE_INPUT}
                                value={r.stock}
                                disabled={busy}
                                aria-label={tSizes('stockFor', {
                                  name: `${prod.name} · ${r.label}`,
                                })}
                                onChange={e =>
                                  updateRow(prod.id, r.variantId, {
                                    stock: e.target.value,
                                    stockTouched: true,
                                  })
                                }
                                className={FIELD_CLASSES}
                              />
                              <SizeConflict
                                row={r}
                                onChange={patch => updateRow(prod.id, r.variantId, patch)}
                              />
                            </td>
                            <td className="px-3 py-2">
                              <input
                                {...DECIMAL_INPUT}
                                // a size that follows the product shows the product's price until one is typed;
                                // emptied, an own price follows the product again
                                value={shownPrice(r, minorToDecimalString(prod.priceMinor), false)}
                                placeholder={minorToDecimalString(prod.priceMinor)}
                                disabled={busy || prod.goldPriced}
                                aria-label={tSizes('priceFor', {
                                  name: `${prod.name} · ${r.label}`,
                                })}
                                onChange={e =>
                                  updateRow(prod.id, r.variantId, {
                                    priceMajor: e.target.value,
                                    priceTouched: true,
                                  })
                                }
                                className={FIELD_CLASSES}
                              />
                              {patches.find(p => p.variantId === r.variantId)?.body
                                .compareAtPrice === null && (
                                <p className="mt-1 text-sm text-muted-foreground">
                                  {tSizes('compareAtCleared')}
                                </p>
                              )}
                            </td>
                          </tr>
                        ));
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              <div className="flex justify-end gap-3 pt-2">
                <Button variant="outline" onClick={closeWindow} disabled={busy}>
                  {t('massEdit.cancel')}
                </Button>
                <Button onClick={handleSaveVariants} disabled={savingVariants || loadingVariants}>
                  {savingVariants ? t('massEdit.variantSaving') : t('massEdit.variantSaveAll')}
                </Button>
              </div>
            </>
          )}
        </div>
      )}
    </Modal>
  );
}
