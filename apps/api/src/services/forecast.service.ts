/**
 * Sales forecast (docs/plans/2026-11-14-sales-forecasting.md, first version): the stock-out forecast per product and the
 * store revenue card. Statistics in code decide every number (lib/forecast/math.ts); no model writes one. A store or product
 * without enough sales gets `insufficient`, never a made-up figure or a zero.
 *
 * Definitions:
 *  - days are CAIRO days (regionDayStartOffset); today is partial and left out of the history, the forecast starts today;
 *  - revenue = the ONE revenue definition (`netRevenueWindows`): cancelled, refunded, failed and unconfirmed orders are out,
 *    unpaid cash-on-delivery counts when ordered, each order net of what was refunded. Integer piastres;
 *  - product demand = order lines of the same order population (status/payment exclusions of `revenue-sql`), in units;
 *  - every read carries `storeId`; one store's failure is its own (the caller catches per store).
 * Computed on request from the order history (no new table, no job), so a store that fails never affects another.
 */
import {
  regionDayStartOffset,
  zonedIsoDay,
  REGION,
  NON_REVENUE_ORDER_STATUSES,
} from '@ebda/shared';
import { storeDb } from '../lib/repo-factory';
import { readInStoreContext } from '../lib/store-scoped-read';
import { netRevenueWindows } from './revenue.service';
import {
  chooseMethod,
  confidenceOf,
  forecastPath,
  historyDays,
  std,
  stockoutIndex,
  type Confidence,
  type ForecastMethod,
} from '../lib/forecast/math';

/** Minimums: below these the answer is `insufficient` (constants set 2026-12-07). */
export const MIN_REVENUE_HISTORY_DAYS = 56;
export const MIN_SKU_HISTORY_DAYS = 28;
export const MIN_SKU_SALE_DAYS = 4;
export const REVENUE_WINDOW_DAYS = 182;
export const SKU_WINDOW_DAYS = 120;
const MAX_SKUS = 300;
export const LISTED_STOCKOUT_DAYS = 30;

export type RevenueForecast =
  | { status: 'insufficient'; historyDays: number; neededDays: number }
  | {
      status: 'ok';
      asOf: string;
      basis: 'net_booked_orders';
      method: ForecastMethod;
      /** 30 / 60 / 90 day totals in integer piastres with a likely range (about 80 percent) */
      horizons: Array<{ days: 30 | 60 | 90; total: number; low: number; high: number }>;
      /** weekly backtest error on the store's own history, 0..1+; null = could not be scored */
      wape: number | null;
      /** forecast shown greyed in the UI when the store's own backtest says it is weak */
      lowAccuracy: boolean;
      historyDays: number;
      confidence: Confidence;
    };

export interface StockoutRow {
  productId: string;
  variantId: string | null;
  name: string;
  nameAr: string | null;
  variantName: string | null;
  stock: number;
  /** Cairo date (YYYY-MM-DD) the shelf is expected to be empty */
  stockoutDate: string;
  daysOfCover: number;
  /** expected units over the next 30 days (middle estimate) and a cautious (P80) figure */
  demand30d: number;
  demand30dHigh: number;
  method: ForecastMethod;
  confidence: Confidence;
}

export interface StockoutForecast {
  asOf: string;
  rows: StockoutRow[];
  /** products with stock whose sales history is too thin to forecast: never guessed */
  notEnoughSales: number;
  /** products that could be forecast and are not expected to run out within the listed window */
  fineForNow: number;
}

function cairoDays(now: Date, count: number): { starts: Date[]; ends: Date[]; startDow: number } {
  const starts: Date[] = [];
  const ends: Date[] = [];
  for (let i = count; i >= 1; i--) {
    starts.push(regionDayStartOffset(now, -i, REGION.timezone));
    ends.push(regionDayStartOffset(now, -i + 1, REGION.timezone));
  }
  const dow = new Date(`${zonedIsoDay(starts[0]!, REGION.timezone)}T12:00:00Z`).getUTCDay();
  return { starts, ends, startDow: dow };
}

export async function revenueForecast(
  storeId: string,
  now: Date = new Date()
): Promise<RevenueForecast> {
  const { starts, ends, startDow } = cairoDays(now, REVENUE_WINDOW_DAYS);
  const rows = await netRevenueWindows(
    storeId,
    starts.map((from, i) => ({ from, to: ends[i]! }))
  );
  const series = rows.map(r => Math.max(0, Math.round(r.revenue)));
  const hist = historyDays(series);
  if (hist < MIN_REVENUE_HISTORY_DAYS)
    return { status: 'insufficient', historyDays: hist, neededDays: MIN_REVENUE_HISTORY_DAYS };
  const first = series.findIndex(x => x > 0);
  const live = series.slice(first);
  const liveDow = (startDow + first) % 7;
  const chosen = chooseMethod(live, liveDow);
  const path = forecastPath(chosen.method, live, liveDow, 90);
  // Likely range: the store's own weekly errors, grown with the square root of the horizon (no distribution is assumed beyond that).
  const sigmaWeek = std(chosen.test.horizonErrors);
  const horizons = ([30, 60, 90] as const).map(days => {
    const total = Math.round(path.slice(0, days).reduce((a, b) => a + b, 0));
    const spread = Math.round(1.28 * sigmaWeek * Math.sqrt(days / 7));
    return { days, total, low: Math.max(0, total - spread), high: total + spread };
  });
  const wape = chosen.test.wape;
  return {
    status: 'ok',
    asOf: zonedIsoDay(starts[starts.length - 1]!, REGION.timezone),
    basis: 'net_booked_orders',
    method: chosen.method,
    horizons,
    wape,
    lowAccuracy: wape === null || wape > 0.45,
    historyDays: hist,
    confidence: confidenceOf(hist, wape),
  };
}

export async function stockoutForecast(
  storeId: string,
  now: Date = new Date()
): Promise<StockoutForecast> {
  const { starts, startDow } = cairoDays(now, SKU_WINDOW_DAYS);
  const since = starts[0]!;
  const todayStart = regionDayStartOffset(now, 0, REGION.timezone);
  const db = await storeDb(storeId);
  const lines = await readInStoreContext(storeId, () =>
    db.orderItem.findMany({
      where: {
        order: {
          storeId,
          status: { notIn: [...NON_REVENUE_ORDER_STATUSES] },
          paymentStatus: { notIn: ['failed', 'refunded'] },
          createdAt: { gte: since, lt: todayStart },
        },
      },
      select: {
        productId: true,
        variantId: true,
        quantity: true,
        order: { select: { createdAt: true } },
      },
    })
  );
  const bySku = new Map<string, { productId: string; variantId: string | null; s: number[] }>();
  for (const l of lines) {
    const i = starts.findIndex((st, k) => {
      const t = new Date(l.order.createdAt).getTime();
      return t >= st.getTime() && (k === starts.length - 1 || t < starts[k + 1]!.getTime());
    });
    if (i < 0) continue;
    const key = `${l.productId}:${l.variantId ?? ''}`;
    const e = bySku.get(key) ?? {
      productId: l.productId,
      variantId: l.variantId ?? null,
      s: Array.from({ length: SKU_WINDOW_DAYS }, () => 0),
    };
    e.s[i] = (e.s[i] ?? 0) + Math.max(0, l.quantity);
    bySku.set(key, e);
  }
  const candidates = [...bySku.values()]
    .sort((a, b) => b.s.reduce((x, y) => x + y, 0) - a.s.reduce((x, y) => x + y, 0))
    .slice(0, MAX_SKUS);
  const productIds = [...new Set(candidates.map(c => c.productId))];
  const [products, variants] = productIds.length
    ? await readInStoreContext(storeId, () =>
        Promise.all([
          db.product.findMany({
            where: { storeId, id: { in: productIds }, deletedAt: null },
            select: { id: true, name: true, nameAr: true, inventory: true, trackInventory: true },
          }),
          db.productVariant.findMany({
            where: { productId: { in: productIds } },
            select: { id: true, productId: true, title: true, inventory: true },
          }),
        ])
      )
    : [[], []];
  const pById = new Map(products.map(p => [p.id, p]));
  const vById = new Map(variants.map(v => [v.id, v]));
  const asOf = zonedIsoDay(starts[starts.length - 1]!, REGION.timezone);
  const rows: StockoutRow[] = [];
  let notEnoughSales = 0;
  let fineForNow = 0;
  for (const c of candidates) {
    const p = pById.get(c.productId);
    const v = c.variantId ? vById.get(c.variantId) : undefined;
    if (!p || p.trackInventory === false || (c.variantId && !v)) continue;
    const stock = v ? v.inventory : p.inventory;
    if (stock <= 0) continue; // already out: the low-stock alerts own that case
    const first = c.s.findIndex(x => x > 0);
    const live = c.s.slice(first);
    const saleDays = live.filter(x => x > 0).length;
    if (live.length < MIN_SKU_HISTORY_DAYS || saleDays < MIN_SKU_SALE_DAYS) {
      notEnoughSales += 1;
      continue;
    }
    const liveDow = (startDow + first) % 7;
    const chosen = chooseMethod(live, liveDow);
    const path = forecastPath(chosen.method, live, liveDow, 90);
    const idx = stockoutIndex(path, stock);
    if (idx === null || idx >= LISTED_STOCKOUT_DAYS) {
      fineForNow += 1;
      continue;
    }
    const p50 = path.slice(0, 30).reduce((a, b) => a + b, 0);
    const sigma = std(chosen.test.residuals);
    rows.push({
      productId: c.productId,
      variantId: c.variantId,
      name: p.name,
      nameAr: p.nameAr ?? null,
      variantName: v?.title ?? null,
      stock,
      stockoutDate: zonedIsoDay(regionDayStartOffset(now, idx, REGION.timezone), REGION.timezone),
      daysOfCover: idx,
      demand30d: Math.round(p50),
      demand30dHigh: Math.round(p50 + 0.84 * sigma * Math.sqrt(30)),
      method: chosen.method,
      confidence: confidenceOf(live.length, chosen.test.wape),
    });
  }
  rows.sort((a, b) => a.daysOfCover - b.daysOfCover || a.productId.localeCompare(b.productId));
  return { asOf, rows: rows.slice(0, 10), notEnoughSales, fineForNow };
}
