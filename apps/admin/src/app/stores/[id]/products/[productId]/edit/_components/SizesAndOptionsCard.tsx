'use client';

/**
 * SizesAndOptionsCard: every size of a product (name, price, stock) edited on the product page, saved together with the
 * product by the page's one Save (through the handle). It never deletes, creates or regenerates a variant. Stock goes as a
 * checked change (expectedInventory), so a sale between load and save stays counted. The full sizes page (pictures, swatches,
 * barcodes, adding or removing sizes) stays, one visible link away.
 */
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import Link from 'next/link';
import { Input } from '@ebda/ui';
import { Button } from '@/components/ui/Button';
import { useT } from '@/i18n/useT';
import { apiGet, apiPut } from '@/lib/api';
import { formatPrice } from '@/lib/format';
import { roundToMinor } from '@ebda/shared';
import {
  buildSizesModel,
  buildVariantPatches,
  priceMode,
  totalStock,
  validateSizes,
  type SizeRow,
  type SizesData,
  type SizesModel,
} from './sizes-card-model';

export type SizesSaveResult = { ok: true } | { ok: false; message: string };

export interface SizesCardHandle {
  /**
   * Save the sizes (order, prices, stock). Resolves ok:true when there is nothing to save. `priceMinor` = the price the
   * product is saved with (after a discount), which "same price for all" writes to every size.
   */
  save: (opts?: { priceMinor?: number }) => Promise<SizesSaveResult>;
}

interface Props {
  storeId: string;
  productId: string;
  /** The product price field of the page, as typed (major units). "Same price for all" writes THIS to every size. */
  priceMajor: string;
  /** A gold-priced product: the size prices are not touched, only stock and order. */
  goldPriced: boolean;
  onDirtyChange?: (dirty: boolean) => void;
  /** Number of sizes and the sum of their stock, or null when the product has no sizes. */
  onSummary?: (s: { count: number; stock: number } | null) => void;
  /** Puts the card's body in the page's section card; the page shows no card at all for a product without sizes. */
  wrap?: (body: ReactNode, summary: string) => ReactNode;
}

const sameOrder = (a: string[], b: string[]) =>
  a.length === b.length && a.every((x, i) => x === b[i]);

export const SizesAndOptionsCard = forwardRef<SizesCardHandle, Props>(function SizesAndOptionsCard(
  { storeId, productId, priceMajor, goldPriced, onDirtyChange, onSummary, wrap = body => body },
  ref
) {
  const t = useT('products.edit.sizes');
  const base = `/api/v1/stores/${storeId}/products/${productId}`;
  const [model, setModel] = useState<SizesModel | null>(null);
  const [rows, setRows] = useState<SizeRow[]>([]);
  const [orders, setOrders] = useState<Record<string, string[]>>({});
  const [sameForAll, setSameForAll] = useState(true);
  const [failed, setFailed] = useState(false);
  const [announce, setAnnounce] = useState('');
  const [dragging, setDragging] = useState<{ optionId: string; index: number } | null>(null);

  const applyData = useCallback((data: SizesData) => {
    const m = buildSizesModel(data);
    setModel(m);
    setRows(m.rows);
    setOrders(Object.fromEntries(m.orders.map(o => [o.optionId, o.values.map(v => v.id)])));
    setSameForAll(priceMode(m.rows, m.productPriceMinor).kind === 'same');
  }, []);

  const load = useCallback(async () => {
    const { data, error } = await apiGet<SizesData>(`${base}/variants`);
    if (error || !data || !Array.isArray(data.variants) || !Array.isArray(data.options)) {
      setFailed(true);
      return null;
    }
    setFailed(false);
    applyData(data);
    return data;
  }, [base, applyData]);

  useEffect(() => {
    void load();
  }, [load]);

  const priceMinor = (() => {
    const n = parseFloat(priceMajor);
    return Number.isFinite(n) && n >= 0 ? roundToMinor(n) : (model?.productPriceMinor ?? 0);
  })();
  const patches = model
    ? buildVariantPatches(rows, { sameForAll, productPriceMinor: priceMinor, goldPriced })
    : [];
  const orderChanged = model
    ? model.orders.some(
        o =>
          !sameOrder(
            orders[o.optionId] ?? [],
            o.values.map(v => v.id)
          )
      )
    : false;
  // The page's own price field counts too while "same for all" is on: the patches above already hold it.
  const dirty = patches.length > 0 || orderChanged;

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  const stockNow = totalStock(rows);
  useEffect(() => {
    onSummary?.(rows.length > 0 ? { count: rows.length, stock: stockNow } : null);
  }, [rows.length, stockNow, onSummary]);

  // The handle reads the newest state, never the render the page happened to hold.
  const latest = useRef({ rows, orders, sameForAll, model, priceMinor, goldPriced });
  latest.current = { rows, orders, sameForAll, model, priceMinor, goldPriced };

  useImperativeHandle(
    ref,
    () => ({
      async save(opts): Promise<SizesSaveResult> {
        const s = latest.current;
        if (!s.model) return { ok: true };
        const problem = validateSizes(s.rows, {
          sameForAll: s.sameForAll,
          goldPriced: s.goldPriced,
        });
        if (problem) {
          return {
            ok: false,
            message: t(problem.kind === 'price' ? 'priceInvalid' : 'stockInvalid', {
              name: problem.label,
            }),
          };
        }
        const toSend = buildVariantPatches(s.rows, {
          sameForAll: s.sameForAll,
          productPriceMinor: opts?.priceMinor ?? s.priceMinor,
          goldPriced: s.goldPriced,
        });
        let failure: SizesSaveResult | null = null;
        for (const o of s.model.orders) {
          const now = s.orders[o.optionId] ?? [];
          if (
            sameOrder(
              now,
              o.values.map(v => v.id)
            )
          )
            continue;
          const { error } = await apiPut(`${base}/options/${o.optionId}/values/reorder`, {
            ids: now,
          });
          if (error) {
            failure = { ok: false, message: t('saveFailed', { message: error.message }) };
            break;
          }
        }
        if (!failure) {
          for (const p of toSend) {
            const { error } = await apiPut(`${base}/variants/${p.variantId}`, p.body);
            if (error) {
              failure = {
                ok: false,
                message:
                  error.code === 'STOCK_CHANGED'
                    ? t('stockChanged')
                    : t('saveFailed', { message: error.message }),
              };
              break;
            }
          }
        }
        // What the server holds now (a sale, or the part that did get saved) is the new base either way.
        await load();
        return failure ?? { ok: true };
      },
    }),
    [base, load, t]
  );

  if (failed && !model) return <p className="text-sm text-destructive-ink">{t('loadFailed')}</p>;
  if (!model || model.rows.length === 0) return null;

  const mode = priceMode(model.rows, model.productPriceMinor);
  const updateRow = (id: string, patch: Partial<SizeRow>) =>
    setRows(prev => prev.map(r => (r.variantId === id ? { ...r, ...patch } : r)));

  const move = (optionId: string, from: number, to: number) => {
    const ids = [...(orders[optionId] ?? [])];
    if (to < 0 || to >= ids.length || from === to) return;
    const [m] = ids.splice(from, 1);
    ids.splice(to, 0, m);
    setOrders(prev => ({ ...prev, [optionId]: ids }));
    const list = model.orders.find(o => o.optionId === optionId);
    const name = list?.values.find(v => v.id === m)?.label ?? '';
    setAnnounce(t('moved', { name, position: to + 1, total: ids.length }));
    // keep the focus on the moved item's button after React re-renders the list
    requestAnimationFrame(() => document.getElementById(`size-order-${optionId}-${m}`)?.focus());
  };

  return wrap(
    <div className="space-y-5" data-testid="sizes-card">
      {!goldPriced && (
        <div>
          <label className="flex min-h-11 items-center gap-3 text-sm font-medium text-foreground">
            <input
              type="checkbox"
              className="h-5 w-5"
              checked={sameForAll}
              onChange={e => setSameForAll(e.target.checked)}
            />
            {t('samePrice')}
          </label>
          <p className="text-sm text-muted-foreground">
            {sameForAll
              ? t('samePriceNote')
              : mode.kind === 'different'
                ? t('differentNote', {
                    min: formatPrice(mode.minMinor),
                    max: formatPrice(mode.maxMinor),
                  })
                : t('samePriceNote')}
          </p>
        </div>
      )}

      <ul className="space-y-3">
        {rows.map(r => (
          <li key={r.variantId} className="rounded-lg border border-border bg-background p-3">
            <p className="mb-2 text-sm font-semibold text-foreground">{r.label}</p>
            <div className="grid grid-cols-2 gap-3">
              {!goldPriced && (
                <Input
                  label={t('colPrice')}
                  aria-label={t('priceFor', { name: r.label })}
                  type="number"
                  inputMode="decimal"
                  step="0.01"
                  min={0}
                  disabled={sameForAll}
                  value={sameForAll ? priceMajor : r.priceMajor}
                  onChange={e => updateRow(r.variantId, { priceMajor: e.target.value })}
                />
              )}
              <Input
                label={t('colStock')}
                aria-label={t('stockFor', { name: r.label })}
                type="number"
                inputMode="numeric"
                min={0}
                value={r.stock}
                onChange={e => updateRow(r.variantId, { stock: e.target.value })}
              />
            </div>
          </li>
        ))}
      </ul>
      <p className="text-sm text-muted-foreground">{t('totalStock', { count: stockNow })}</p>

      {model.orders.map(o => {
        const ids = orders[o.optionId] ?? [];
        return (
          <div key={o.optionId}>
            <h3 className="text-sm font-semibold text-foreground">
              {t('orderTitle', { name: o.name })}
            </h3>
            <p className="mb-2 text-sm text-muted-foreground">{t('orderHint')}</p>
            <ul className="space-y-2">
              {ids.map((id, i) => {
                const v = o.values.find(x => x.id === id);
                if (!v) return null;
                return (
                  <li
                    key={id}
                    draggable
                    onDragStart={() => setDragging({ optionId: o.optionId, index: i })}
                    onDragOver={e => e.preventDefault()}
                    onDrop={() => {
                      if (dragging && dragging.optionId === o.optionId)
                        move(o.optionId, dragging.index, i);
                      setDragging(null);
                    }}
                    onDragEnd={() => setDragging(null)}
                    className="flex items-center justify-between gap-2 rounded-lg border border-border bg-background ps-3"
                  >
                    <span className="text-sm text-foreground">{v.label}</span>
                    <span className="flex">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        id={`size-order-${o.optionId}-${id}`}
                        aria-label={t('moveUp', { name: v.label })}
                        disabled={i === 0}
                        onClick={() => move(o.optionId, i, i - 1)}
                        onKeyDown={e => {
                          if (e.key === 'ArrowDown') {
                            e.preventDefault();
                            move(o.optionId, i, i + 1);
                          }
                        }}
                      >
                        <span aria-hidden>↑</span>
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t('moveDown', { name: v.label })}
                        disabled={i === ids.length - 1}
                        onClick={() => move(o.optionId, i, i + 1)}
                      >
                        <span aria-hidden>↓</span>
                      </Button>
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
      <p className="sr-only" role="status" aria-live="polite">
        {announce}
      </p>

      <p className="text-sm">
        <Link
          href={`/stores/${storeId}/products/${productId}/variants`}
          className="inline-flex min-h-11 items-center font-medium text-primary underline"
        >
          {t('fullPage')}
        </Link>
        <span className="text-muted-foreground"> · {t('fullPageHint')}</span>
      </p>
    </div>,
    t('summary', { count: rows.length, stock: stockNow })
  );
});
