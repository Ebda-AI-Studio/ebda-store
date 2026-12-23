/**
 * Sales forecast (docs/plans/2026-11-14-sales-forecasting.md, first version): the stock-out forecast per product and the
 * store revenue card. Statistics in code decide every number (lib/forecast/math.ts); no model writes one. A store or product
 * without enough sales gets `insufficient`, never a made-up figure or a zero.
 *
 * Definitions:
 *  - days are CAIRO days (regionDayStartOffset); today is partial and left out of the history, the forecast starts today;
 *  - revenue = the ONE revenue definition (`netRevenueWindows`): cancelled, refunded, failed and unconfirmed orders are out,
 *    unpaid cash-on-delivery counts when ordered, each order net of what was refunded. Integer piastres;
 *  - product demand = order lines of the same order population, in units, summed per day in the store's database;
 *  - every read carries `storeId`; one store's failure is its own (the caller catches per store).
 * Computed on request from the order history (no new table, no job), so a store that fails never affects another.
 */
import { regionDayStartOffset, zonedIsoDay, REGION } from '@ebda/shared';
import { storeDb, storeMoney } from '../lib/repo-factory';
import { readInStoreContext } from '../lib/store-scoped-read';
import { netRevenueWindows } from './revenue.service';
import {
  chooseMethod,
  confidenceOf,
  forecastPath,
  historyDays,
  likelySpread,
  stockoutIndex,
  type Confidence,
  type ForecastMethod,
} from '../lib/forecast/math';

/** Minimums: below these the answer is `insufficient` (constants set 2026-12-07). */
const MIN_REVENUE_HISTORY_DAYS = 56;
const MIN_SKU_HISTORY_DAYS = 28;
const MIN_SKU_SALE_DAYS = 4;
/** From one week to MIN_SKU_HISTORY_DAYS a product gets only a run-out WARNING from its recent rate (plan 2026-11-14, cold start). */
const MIN_EARLY_WARNING_DAYS = 7;
const REVENUE_WINDOW_DAYS = 182;
const SKU_WINDOW_DAYS = 120;
const MAX_SKUS = 300;
const LISTED_STOCKOUT_DAYS = 30;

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
  variantNameAr: string | null;
  stock: number;
  /** Cairo date (YYYY-MM-DD) the shelf is expected to be empty */
  stockoutDate: string;
  daysOfCover: number;
  /** expected units over the next 30 days (middle estimate) and a cautious (P80) figure */
  demand30d: number;
  demand30dHigh: number;
  /** `velocity_fallback`: under 28 days of history, the recent average rate, always low confidence */
  method: ForecastMethod | 'velocity_fallback';
  confidence: Confidence;
}

const sum = (units: number[]): number => units.reduce((a, b) => a + b, 0);

/** One product's next 90 days: the backtested method once it has four weeks of history, before that the higher of its recent rates. */
function productPath(live: number[], liveDow: number) {
  if (live.length < MIN_SKU_HISTORY_DAYS) {
    const perDay = Math.max(sum(live.slice(-7)) / 7, sum(live) / live.length);
    const path: number[] = Array(90).fill(perDay);
    return { path, method: 'velocity_fallback' as const, wape: null, spread: 0 };
  }
  const chosen = chooseMethod(live, liveDow);
  const path = forecastPath(chosen.method, live, liveDow, 90);
  const spread = likelySpread(chosen.test.residuals, 30, 0.84);
  return { path, method: chosen.method, wape: chosen.test.wape, spread };
}

interface StockoutForecast {
  asOf: string;
  rows: StockoutRow[];
  /** products with stock whose sales history is too thin to forecast: never guessed */
  notEnoughSales: number;
  /** products that could be forecast and are not expected to run out within the listed window */
  fineForNow: number;
  /** more products sold than the forecast covers: only the best sellers are forecast */
  capped: boolean;
  maxProducts: number;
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
  // Likely range: from the store's own weekly errors in the backtest.
  const horizons = ([30, 60, 90] as const).map(days => {
    const total = Math.round(path.slice(0, days).reduce((a, b) => a + b, 0));
    const spread = Math.round(likelySpread(chosen.test.horizonErrors, days / 7, 1.28));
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

/**
 * Units sold per product on each Cairo day of the window (oldest first), grouped in the store's own database: no order line is
 * loaded here, and every order of the window is in the sums. At most MAX_SKUS products, the best sellers.
 */
// pq-allow(unused-export): test seam, imported by apps/api/workers-do/sales-forecast.test.ts
export async function productDemandDays(storeId: string, now: Date) {
  const { starts, ends, startDow } = cairoDays(now, SKU_WINDOW_DAYS);
  const money = await storeMoney(storeId);
  if (!money) throw new Error(`forecast: store ${storeId} is not on its Durable Object`);
  const all = await money.analyticsProductDays({
    windows: starts.map((from, i) => ({ fromMs: from.getTime(), toMs: ends[i]!.getTime() })),
    limit: MAX_SKUS + 1, // one more than shown: tells "exactly 300" from "more than 300"
  });
  return { starts, startDow, products: all.slice(0, MAX_SKUS), capped: all.length > MAX_SKUS };
}

export async function stockoutForecast(
  storeId: string,
  now: Date = new Date()
): Promise<StockoutForecast> {
  const { starts, startDow, products: candidates, capped } = await productDemandDays(storeId, now);
  const db = await storeDb(storeId);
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
            select: { id: true, productId: true, title: true, titleAr: true, inventory: true },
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
    const first = c.units.findIndex(x => x > 0);
    if (first < 0) continue;
    const live = c.units.slice(first);
    const saleDays = live.filter(x => x > 0).length;
    if (live.length < MIN_EARLY_WARNING_DAYS || saleDays < MIN_SKU_SALE_DAYS) {
      notEnoughSales += 1;
      continue;
    }
    const { path, method, wape, spread } = productPath(live, (startDow + first) % 7);
    const idx = stockoutIndex(path, stock);
    if (idx === null || idx >= LISTED_STOCKOUT_DAYS) {
      // Short history only ever warns: it is never enough to say a product is fine.
      if (live.length < MIN_SKU_HISTORY_DAYS) notEnoughSales += 1;
      else fineForNow += 1;
      continue;
    }
    const p50 = sum(path.slice(0, 30));
    rows.push({
      productId: c.productId,
      variantId: c.variantId,
      name: p.name,
      nameAr: p.nameAr ?? null,
      variantName: v?.title ?? null,
      variantNameAr: v?.titleAr ?? null,
      stock,
      stockoutDate: zonedIsoDay(regionDayStartOffset(now, idx, REGION.timezone), REGION.timezone),
      daysOfCover: idx,
      demand30d: Math.round(p50),
      demand30dHigh: Math.round(p50 + spread),
      method,
      confidence: confidenceOf(live.length, wape),
    });
  }
  rows.sort((a, b) => a.daysOfCover - b.daysOfCover || a.productId.localeCompare(b.productId));
  return {
    asOf,
    rows: rows.slice(0, 10),
    notEnoughSales,
    fineForNow,
    capped,
    maxProducts: MAX_SKUS,
  };
}
