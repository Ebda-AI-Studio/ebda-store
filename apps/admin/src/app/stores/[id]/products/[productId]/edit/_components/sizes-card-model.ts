/**
 * The "Sizes and options" card of the product page: the pure part. What the card shows from the variants answer, which
 * price mode it is in, what Save sends. Save only ever PUTs price / inventory (as a checked change) of variants that exist,
 * plus the order of the option values: it never deletes, creates or regenerates a variant (ids, SKUs, stock holds and order
 * history stay).
 */
import { minorToDecimalString, orderOptionValues, readMinor, readWhole } from '@ebda/shared';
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
  /** The size has a price of its own stored; false = it FOLLOWS the product's price (nothing is stored on it). */
  ownPrice: boolean;
  /** Its stored compare-at price (a stale one is cleared together with a price change). */
  compareAtMinor: number | null;
  /** The stock the merchant SAW: what a stock change is compared against on the server. */
  loadedStock: number;
  /** After a refused stock change: the live stock, shown beside the typed number until the merchant decides. */
  liveStock: number | null;
  /** The merchant typed in the price field (a following size shows the page price until then). */
  priceTouched: boolean;
  /** The merchant typed in the stock field since the page showed it (retyping the first number after a conflict counts). */
  stockTouched: boolean;
}

interface OrderList {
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

/** One size as the card and the bulk editor show it: a size with no price of its own follows the product's. */
export function sizeRowFromVariant(
  v: {
    id: string;
    title: string;
    isActive?: boolean;
    price: number | null;
    compareAtPrice?: number | null;
    inventory?: number | null;
  },
  productPriceMinor: number
): SizeRow {
  return {
    variantId: v.id,
    label: v.title,
    isActive: v.isActive !== false,
    priceMajor: minorToDecimalString(v.price ?? productPriceMinor),
    // a product may legitimately stand below zero (backorder): the seen number is kept as it is
    stock: String(v.inventory ?? 0),
    loadedPriceMinor: v.price ?? productPriceMinor,
    ownPrice: v.price !== null && v.price !== undefined,
    compareAtMinor: v.compareAtPrice ?? null,
    loadedStock: v.inventory ?? 0,
    liveStock: null,
    priceTouched: false,
    stockTouched: false,
  };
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
  const rows = sorted.map(v => sizeRowFromVariant(v, data.product.price));
  return { rows, orders, productPriceMinor: data.product.price };
}

/** Disabled sizes are not stock (same rule as the API's effective inventory). */
export function totalStock(rows: readonly SizeRow[]): number {
  return rows
    .filter(r => r.isActive)
    .reduce((n, r) => n + Math.max(0, stockNumber(r.stock) ?? 0), 0);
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

/** A typed price as piastres through the shared reader; null when empty OR unreadable (callers tell them apart by the text). */
function parseMinor(input: string): number | null {
  const r = readMinor(input);
  return r.kind === 'ok' ? r.value : null;
}

/** A typed stock through the shared reader; null when empty or unreadable. A minus is read (a backorder shown as it is). */
function stockNumber(input: string): number | null {
  const r = readWhole(input, { negative: true });
  return r.kind === 'ok' ? r.value : null;
}

interface PatchOptions {
  sameForAll: boolean;
  /** An emptied own price means "follow the product price again" (null), instead of being refused. */
  emptyFollows?: boolean;
  /** The product price now: sizes that follow it get nothing written, sizes with their own price lose it. */
  productPriceMinor: number;
  goldPriced: boolean;
}

interface VariantPatch {
  variantId: string;
  body: {
    price?: number | null;
    compareAtPrice?: null;
    inventory?: number;
    expectedInventory?: number;
  };
}

/**
 * A typed stock is a change when it differs from what the merchant saw, or when it is typed again after a conflict (the
 * merchant meant that number). An untouched field is never sent. Typed stock is never negative; the seen one may be.
 */
function stockEdited(r: SizeRow): boolean {
  const stock = stockNumber(r.stock);
  if (stock === null || stock < 0) return false;
  return stock !== r.loadedStock || (r.liveStock !== null && r.stockTouched);
}

/** The price a size field shows: a size that follows the product shows the page's price until the merchant types one. */
export function shownPrice(r: SizeRow, pageMajor: string, sameForAll: boolean): string {
  return sameForAll || (!r.ownPrice && !r.priceTouched) ? pageMajor : r.priceMajor;
}

/**
 * Exactly what Save sends: only what changed, price never for a gold-priced product, stock as a checked change.
 * "Same price for all" means the sizes FOLLOW the product: a size with no price of its own gets nothing, a size with one
 * that differs loses it (null). A fixed price is never written into a size because of that box.
 */
export function buildVariantPatches(rows: readonly SizeRow[], o: PatchOptions): VariantPatch[] {
  const out: VariantPatch[] = [];
  for (const r of rows) {
    const body: VariantPatch['body'] = {};
    if (!o.goldPriced) {
      if (o.sameForAll) {
        if (r.ownPrice && r.loadedPriceMinor !== o.productPriceMinor) body.price = null;
      } else if (r.priceTouched && o.emptyFollows && r.ownPrice && r.priceMajor.trim() === '') {
        body.price = null;
      } else if (r.priceTouched) {
        // against what the size is sold at NOW: its own price, or the product's price as typed on the page
        const target = parseMinor(r.priceMajor);
        const current = r.ownPrice ? r.loadedPriceMinor : o.productPriceMinor;
        if (target !== null && target !== current) body.price = target;
      }
      // A compare-at price of the size belongs to its old price: it goes with it.
      if (body.price !== undefined && r.compareAtMinor !== null) body.compareAtPrice = null;
    }
    if (stockEdited(r)) {
      const typed = stockNumber(r.stock) as number;
      body.inventory = typed;
      // retyped the first number after a conflict: compare with the live stock the merchant looked at
      body.expectedInventory =
        typed === r.loadedStock && r.liveStock !== null ? r.liveStock : r.loadedStock;
    }
    if (Object.keys(body).length > 0) out.push({ variantId: r.variantId, body });
  }
  return out;
}

/**
 * The server's rows folded into what the merchant has on screen. A value the merchant typed is never replaced or dropped:
 * only fields they did not touch take the server's number. A stock edit keeps the OLD base (the number the merchant saw), so
 * the server can still refuse it; when the live stock moved meanwhile it is shown beside the typed one. A size that was just
 * saved takes everything from the server. A size the server already holds at the typed stock (an answer that got lost)
 * is simply saved.
 */
export function mergeRows(
  prev: readonly SizeRow[],
  server: readonly SizeRow[],
  o: { saved?: ReadonlySet<string>; live?: ReadonlyMap<string, number> } = {}
): SizeRow[] {
  const before = new Map(prev.map(r => [r.variantId, r]));
  return server.map(s => {
    const p = before.get(s.variantId);
    if (!p || o.saved?.has(s.variantId)) return s;
    const typed = stockNumber(p.stock);
    const stockTouched = stockEdited(p);
    const serverHoldsTyped = stockTouched && s.loadedStock === typed;
    const keepStock = stockTouched && !serverHoldsTyped;
    const live = o.live?.get(s.variantId);
    const moved = keepStock && s.loadedStock !== p.loadedStock;
    return {
      ...s,
      priceMajor: p.priceTouched ? p.priceMajor : s.priceMajor,
      priceTouched: p.priceTouched,
      stockTouched: keepStock ? p.stockTouched : false,
      stock: keepStock ? p.stock : s.stock,
      loadedStock: keepStock ? p.loadedStock : s.loadedStock,
      liveStock: keepStock ? (live ?? (moved ? s.loadedStock : p.liveStock)) : null,
    };
  });
}

type SizesProblem = { kind: 'price' | 'stock'; label: string };

/** The first thing that refuses the save, naming the size; null when fine. */
export function validateSizes(
  rows: readonly SizeRow[],
  o: { sameForAll: boolean; goldPriced: boolean; emptyFollows?: boolean }
): SizesProblem | null {
  for (const r of rows) {
    const emptied = !!o.emptyFollows && r.priceMajor.trim() === '';
    if (
      !o.sameForAll &&
      !o.goldPriced &&
      r.priceTouched &&
      !emptied &&
      parseMinor(r.priceMajor) === null
    ) {
      return { kind: 'price', label: r.label };
    }
    const n = stockNumber(r.stock);
    // a number the merchant did not touch may be below zero (backorder); a typed one may not, and unreadable text is refused
    if ((n === null || n < 0) && r.stock.trim() !== String(r.loadedStock))
      return { kind: 'stock', label: r.label };
  }
  return null;
}

/**
 * After a save without a reload: a size that was SAVED takes what was sent as its new base (never the old number, or the
 * next save would compare against a stock that no longer exists and could undo a sale); a size whose stock was REFUSED
 * keeps the typed value and shows the live number beside it; every other size is left as typed.
 */
export function rebaseAfterSave(
  rows: readonly SizeRow[],
  sent: readonly VariantPatch[],
  o: { saved: ReadonlySet<string>; live?: ReadonlyMap<string, number>; productPriceMinor: number }
): SizeRow[] {
  return rows.map(r => {
    const live = o.live?.get(r.variantId);
    if (live !== undefined && !o.saved.has(r.variantId)) return { ...r, liveStock: live };
    const body = sent.find(p => p.variantId === r.variantId)?.body;
    if (!body || !o.saved.has(r.variantId)) return r;
    const next: SizeRow = { ...r };
    if (body.price !== undefined) {
      next.ownPrice = body.price !== null;
      next.loadedPriceMinor = body.price ?? o.productPriceMinor;
      next.priceMajor = minorToDecimalString(next.loadedPriceMinor);
      next.priceTouched = false;
      if (body.compareAtPrice === null) next.compareAtMinor = null;
    }
    if (body.inventory !== undefined) {
      next.loadedStock = body.inventory;
      next.stock = String(body.inventory);
      next.liveStock = null;
      next.stockTouched = false;
    }
    return next;
  });
}

/**
 * "Set all" / "add or subtract": the typed stock of every size. Add or subtract starts from what the field shows NOW (a
 * hand-typed number included). Stock may not go below zero by typing: a size that would is left as it is and named.
 */
export function applyStockToAll(
  rows: readonly SizeRow[],
  mode: 'set' | 'adjust',
  value: number
): { rows: SizeRow[]; refused: string[] } {
  const refused: string[] = [];
  const out = rows.map(r => {
    const shown = stockNumber(r.stock);
    if (mode === 'adjust' && shown === null) {
      refused.push(r.label);
      return r;
    }
    const next = mode === 'set' ? value : (shown as number) + value;
    if (next < 0) {
      refused.push(r.label);
      return r;
    }
    return { ...r, stock: String(next), stockTouched: true };
  });
  return { rows: out, refused };
}
