/**
 * The "Sizes and options" card of the product page: the pure part. What the card shows from the variants answer, which
 * price mode it is in, what Save sends. Save only ever PUTs price / inventory (as a checked change) of variants that exist,
 * plus the order of the option values: it never deletes, creates or regenerates a variant (ids, SKUs, stock holds and order
 * history stay).
 */
import { minorToDecimalString, roundToMinor, orderOptionValues } from '@ebda/shared';
import type { Option, Variant } from '../../variants/_components/types';

export interface SizeRow {
  variantId: string;
  label: string;
  isActive: boolean;
  /** Price in major units as typed. */
  priceMajor: string;
  /** Stock as typed. */
  stock: string;
  /** What the server had at load: the price in piastres (a size with none of its own follows the product's), stock. */
  loadedPriceMinor: number;
  loadedStock: number;
}

export interface OrderList {
  optionId: string;
  name: string;
  nameAr: string | null;
  values: Array<{ id: string; label: string; labelAr: string | null }>;
}

export interface SizesData {
  product: { price: number };
  options: Option[];
  variants: Variant[];
}

export interface SizesModel {
  rows: SizeRow[];
  orders: OrderList[];
  /** The price of the product when loaded (piastres): a size with no price of its own follows it. */
  productPriceMinor: number;
}

export function buildSizesModel(data: SizesData): SizesModel {
  const orders: OrderList[] = data.options
    .map(o => ({
      optionId: o.id,
      name: o.name,
      nameAr: o.nameAr,
      values: orderOptionValues(o.values).map(v => ({
        id: v.id,
        label: v.value,
        labelAr: v.valueAr,
      })),
    }))
    .filter(o => o.values.length >= 2);
  // Rows follow the order of the first option's values, then of the others (a stable sort of the stored variant order).
  const rank = new Map<string, number>();
  data.options.forEach(o => orderOptionValues(o.values).forEach((v, i) => rank.set(v.id, i)));
  const keyOf = (v: Variant) => v.optionValues.map(ov => rank.get(ov.valueId) ?? 0);
  const sorted = data.variants
    .map((v, i) => ({ v, i, k: keyOf(v) }))
    .sort((a, b) => {
      for (let n = 0; n < Math.max(a.k.length, b.k.length); n++) {
        const d = (a.k[n] ?? 0) - (b.k[n] ?? 0);
        if (d) return d;
      }
      return a.i - b.i;
    })
    .map(x => x.v);
  const rows = sorted.map(v => ({
    variantId: v.id,
    label: v.title,
    isActive: v.isActive !== false,
    priceMajor: minorToDecimalString(v.price ?? data.product.price),
    stock: String(Math.max(0, v.inventory ?? 0)),
    loadedPriceMinor: v.price ?? data.product.price,
    loadedStock: Math.max(0, v.inventory ?? 0),
  }));
  return { rows, orders, productPriceMinor: data.product.price };
}

/** Disabled sizes are not stock (same rule as the API's effective inventory). */
export function totalStock(rows: readonly SizeRow[]): number {
  return rows.filter(r => r.isActive).reduce((n, r) => n + (parseInt(r.stock, 10) || 0), 0);
}

/** "same" = every size costs what the product costs; else the range, to say so in one line. */
export function priceMode(
  rows: readonly SizeRow[],
  productPriceMinor: number
): { kind: 'same' } | { kind: 'different'; minMinor: number; maxMinor: number } {
  const prices = rows.map(r => r.loadedPriceMinor);
  if (prices.every(p => p === productPriceMinor)) return { kind: 'same' };
  return { kind: 'different', minMinor: Math.min(...prices), maxMinor: Math.max(...prices) };
}

function parseMinor(input: string): number | null {
  const s = input.trim();
  if (!s) return null;
  const n = parseFloat(s);
  if (!Number.isFinite(n) || n < 0) return null;
  return roundToMinor(n);
}

export interface PatchOptions {
  sameForAll: boolean;
  /** The product price now (what "same for all" writes). */
  productPriceMinor: number;
  goldPriced: boolean;
}

export interface VariantPatch {
  variantId: string;
  body: { price?: number; inventory?: number; expectedInventory?: number };
}

/** Exactly what Save sends: only what changed, price never for a gold-priced product, stock as a checked change. */
export function buildVariantPatches(rows: readonly SizeRow[], o: PatchOptions): VariantPatch[] {
  const out: VariantPatch[] = [];
  for (const r of rows) {
    const body: VariantPatch['body'] = {};
    if (!o.goldPriced) {
      const target = o.sameForAll ? o.productPriceMinor : parseMinor(r.priceMajor);
      if (target !== null && target !== r.loadedPriceMinor) body.price = target;
    }
    const stock = parseInt(r.stock, 10);
    if (Number.isFinite(stock) && stock >= 0 && stock !== r.loadedStock) {
      body.inventory = stock;
      body.expectedInventory = r.loadedStock;
    }
    if (Object.keys(body).length > 0) out.push({ variantId: r.variantId, body });
  }
  return out;
}

export type SizesProblem = { kind: 'price' | 'stock'; label: string };

/** The first thing that refuses the save, naming the size; null when fine. */
export function validateSizes(
  rows: readonly SizeRow[],
  o: { sameForAll: boolean; goldPriced: boolean }
): SizesProblem | null {
  for (const r of rows) {
    if (!o.sameForAll && !o.goldPriced && parseMinor(r.priceMajor) === null) {
      return { kind: 'price', label: r.label };
    }
    const s = r.stock.trim();
    if (!/^\d+$/.test(s)) return { kind: 'stock', label: r.label };
  }
  return null;
}
