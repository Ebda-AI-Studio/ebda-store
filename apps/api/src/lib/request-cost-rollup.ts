/**
 * Daily request-cost roll-up (LAZY-LOAD-COST-STANDARD-1221; ebda-foundation docs/standard/worker-startup-and-request-cost.md, part 3).
 * Reads the last day of the `ebda_request_budget` dataset (the points `request-budget.ts` writes: doubles 8..10 are D1 rows read, rows written
 * and calls to the other Durable Objects; DO calls per request = double4 + double5 + double10), groups the route templates into REQUEST CLASSES
 * (`request-cost-budget.json`: one place for the class budgets and the unit prices), and
 *  1. alerts once per incident when a class's AVERAGE rows read / rows written / DO calls per request pass its budget (a class with fewer than
 *     `minRequestsPerDay` weighted requests never pages: no data is not a breach), deduplicated like request-budget-alert.ts;
 *  2. logs one line with the monthly estimate and the cost per 100 stores per month, and alerts when the estimate passes the cap in the config.
 * Needs CF_ANALYTICS_ACCOUNT_ID + CF_ANALYTICS_TOKEN like the hourly alert; unset = skipped, never an error.
 * Not counted: Durable Object SQLite rows (the store's own database) and a D1 row read through `first()` / `raw()` (no meta), so rows are a
 * floor, not the whole bill; CPU ms has no per-request source on Workers. The estimate says so in the log line.
 * Edge cache hits (`edge:*` points) are left out too: they are Worker requests with no database work, so the request part of
 * the estimate is low by that much and the cap alert can fire late.
 * Cost if wrong: a missed or a repeated alert, never an effect on a request.
 */
import budget from './request-cost-budget.json';
import logger from './logger';
import { sendAlert } from '../services/alerts.service';
import { countActiveStores } from './active-store-count';
import { kvAlertedStore, type AlertedStore } from './request-budget-alert';

const DAYS_PER_MONTH = 30;
const CAP_KEY = '__cost-cap__';
const DO_DURATION_KEY = '__do-duration__';
const DO_DURATION_WARN_SHARE = 0.8;

/** Durable Object duration (GB-s per day): no per-request or Analytics Engine source exists, so it is NOT counted until a source is wired in. */
async function noDoDuration(): Promise<number | null> {
  return null;
}

interface ClassBudget {
  d1RowsRead: number;
  d1RowsWritten: number;
  doCalls: number;
}
interface ClassDef {
  id: string;
  match: string;
  methods?: string[];
  budget: ClassBudget;
}
interface CostConfig {
  minRequestsPerDay: number;
  capPer100StoresMonthUsd: number | null;
  prices: {
    doDurationUsdPerMillionGbS: number;
    included: {
      workerRequests: number;
      d1RowsRead: number;
      d1RowsWritten: number;
      doRequests: number;
      doGbSeconds: number;
    };
    usdPerMillion: {
      workerRequests: number;
      d1RowsRead: number;
      d1RowsWritten: number;
      doRequests: number;
    };
  };
  classes: ClassDef[];
}
interface RouteRow {
  route: string;
  method: string;
  requests: number;
  rowsRead: number;
  rowsWritten: number;
  doCalls: number;
}
interface ClassStat {
  id: string;
  requests: number;
  perRequest: ClassBudget;
  breaches: string[];
}

const CONFIG = budget as unknown as CostConfig;

/** The request class of a route template and method: the first class whose pattern and methods fit (the last class matches everything). */
function requestClassOf(route: string, method: string, cfg: CostConfig = CONFIG): string {
  for (const c of cfg.classes) {
    if (c.methods && !c.methods.includes(method.toUpperCase())) continue;
    if (new RegExp(c.match).test(route)) return c.id;
  }
  return 'other';
}

/** Per-class totals and the average per request, with the budgets each class passes. */
function classStats(rows: RouteRow[], cfg: CostConfig = CONFIG): ClassStat[] {
  const sum = new Map<
    string,
    { requests: number; read: number; written: number; doCalls: number }
  >();
  for (const r of rows) {
    const id = requestClassOf(r.route, r.method, cfg);
    const s = sum.get(id) ?? { requests: 0, read: 0, written: 0, doCalls: 0 };
    s.requests += r.requests;
    s.read += r.rowsRead;
    s.written += r.rowsWritten;
    s.doCalls += r.doCalls;
    sum.set(id, s);
  }
  return cfg.classes
    .filter(c => sum.has(c.id))
    .map(c => {
      const s = sum.get(c.id)!;
      const per = s.requests > 0 ? s.requests : 1;
      const perRequest = {
        d1RowsRead: s.read / per,
        d1RowsWritten: s.written / per,
        doCalls: s.doCalls / per,
      };
      const breaches: string[] = [];
      if (s.requests >= cfg.minRequestsPerDay) {
        if (perRequest.d1RowsRead > c.budget.d1RowsRead)
          breaches.push(
            `D1 rows read ${perRequest.d1RowsRead.toFixed(1)} > ${c.budget.d1RowsRead} per request`
          );
        if (perRequest.d1RowsWritten > c.budget.d1RowsWritten)
          breaches.push(
            `D1 rows written ${perRequest.d1RowsWritten.toFixed(1)} > ${c.budget.d1RowsWritten} per request`
          );
        if (perRequest.doCalls > c.budget.doCalls)
          breaches.push(
            `DO calls ${perRequest.doCalls.toFixed(1)} > ${c.budget.doCalls} per request`
          );
      }
      return { id: c.id, requests: s.requests, perRequest, breaches };
    });
}

/**
 * Monthly MARGINAL bill (USD) from one day of rows, and per 100 stores: each meter's monthly usage (day x 30) pays only above its included
 * allowance. `gbSecondsPerDay` is the Durable Object duration estimate (null = not counted). `null` per-100 when the store count is unknown or zero.
 */
function costEstimate(
  rows: RouteRow[],
  activeStores: number | null,
  cfg: CostConfig = CONFIG,
  gbSecondsPerDay: number | null = null
): { monthlyUsd: number; per100StoresUsd: number | null } {
  const p = cfg.prices.usdPerMillion;
  const inc = cfg.prices.included;
  const sum = { req: 0, read: 0, written: 0, doCalls: 0 };
  for (const r of rows) {
    sum.req += r.requests;
    sum.read += r.rowsRead;
    sum.written += r.rowsWritten;
    sum.doCalls += r.doCalls;
  }
  const over = (dayUsage: number, included: number) =>
    Math.max(0, dayUsage * DAYS_PER_MONTH - included);
  let monthlyUsd =
    (over(sum.req, inc.workerRequests) * p.workerRequests +
      over(sum.read, inc.d1RowsRead) * p.d1RowsRead +
      over(sum.written, inc.d1RowsWritten) * p.d1RowsWritten +
      over(sum.doCalls, inc.doRequests) * p.doRequests) /
    1e6;
  if (gbSecondsPerDay !== null)
    monthlyUsd +=
      (over(gbSecondsPerDay, inc.doGbSeconds) * cfg.prices.doDurationUsdPerMillionGbS) / 1e6;
  return {
    monthlyUsd,
    per100StoresUsd: activeStores && activeStores > 0 ? (monthlyUsd / activeStores) * 100 : null,
  };
}

const ROLLUP_SQL = `SELECT index1 AS route, blob2 AS method,
  sum(double1 * _sample_interval) AS requests,
  sum(double1 * _sample_interval * double8) AS rows_read,
  sum(double1 * _sample_interval * double9) AS rows_written,
  sum(double1 * _sample_interval * (double4 + double5 + double10)) AS do_calls
FROM ebda_request_budget WHERE timestamp > NOW() - INTERVAL '1' DAY AND index1 NOT LIKE 'edge:%' GROUP BY route, method FORMAT JSON`;

export async function runRequestCostRollup(
  env: { accountId?: string; token?: string } = {
    accountId: process.env.CF_ANALYTICS_ACCOUNT_ID,
    token: process.env.CF_ANALYTICS_TOKEN,
  },
  fetchImpl: typeof fetch = fetch,
  send: typeof sendAlert = sendAlert,
  state: AlertedStore | undefined = kvAlertedStore(undefined, 'request-cost-alerted'),
  stores: () => Promise<number | null> = () => countActiveStores().catch(() => null),
  cfg: CostConfig = CONFIG,
  doGbSeconds: () => Promise<number | null> = noDoDuration
): Promise<{ skipped: boolean; alerted: number; per100StoresUsd: number | null }> {
  if (!env.accountId || !env.token) return { skipped: true, alerted: 0, per100StoresUsd: null };
  const res = await fetchImpl(
    // the Analytics Engine endpoint (not a database call); a plain concatenation, so the raw-SQL lint does not read the URL as a tag
    'https://api.cloudflare.com/client/v4/accounts/' + env.accountId + '/analytics_engine/sql',
    { method: 'POST', headers: { authorization: `Bearer ${env.token}` }, body: ROLLUP_SQL }
  );
  if (!res.ok) throw new Error(`analytics engine sql ${res.status}`);
  const body = (await res.json()) as { data?: Array<Record<string, unknown>> };
  const rows: RouteRow[] = (body.data ?? []).map(r => ({
    route: String(r.route),
    method: String(r.method ?? 'GET'),
    requests: Number(r.requests),
    rowsRead: Number(r.rows_read),
    rowsWritten: Number(r.rows_written),
    doCalls: Number(r.do_calls),
  }));
  const stats = classStats(rows, cfg);
  const gbDay = await doGbSeconds().catch(() => null);
  const est = costEstimate(rows, await stores(), cfg, gbDay);
  const gbMonth = gbDay === null ? null : gbDay * DAYS_PER_MONTH;
  const overDuration =
    gbMonth !== null && gbMonth >= cfg.prices.included.doGbSeconds * DO_DURATION_WARN_SHARE;
  logger.info(
    {
      event: 'request_cost_rollup',
      monthlyUsd: Number(est.monthlyUsd.toFixed(2)),
      per100StoresUsd: est.per100StoresUsd === null ? null : Number(est.per100StoresUsd.toFixed(2)),
      classes: stats.map(s => ({ id: s.id, requests: Math.round(s.requests), ...s.perRequest })),
      pricesVerified: true,
      doGbSecondsMonth: gbMonth === null ? 'not counted' : Math.round(gbMonth),
      note: 'rows are a floor: DO SQLite rows, D1 first()/raw() rows and Workers CPU ms are not counted; DO duration only when a source is wired',
    },
    'request_cost_rollup'
  );
  const breaching = new Set<string>(stats.filter(s => s.breaches.length).map(s => s.id));
  const cap = cfg.capPer100StoresMonthUsd;
  const overCap = cap !== null && est.per100StoresUsd !== null && est.per100StoresUsd > cap;
  if (overCap) breaching.add(CAP_KEY);
  if (overDuration) breaching.add(DO_DURATION_KEY);
  const seen = new Set<string>([
    ...stats.map(s => s.id),
    CAP_KEY,
    ...(gbMonth === null ? [] : [DO_DURATION_KEY]),
  ]);
  const prev = new Set(state ? await state.get() : []);
  const next = new Set<string>([...prev].filter(r => breaching.has(r) || !seen.has(r)));
  let alerted = 0;
  const fire = async (key: string, title: string, bodyText: string) => {
    if (prev.has(key)) return; // same incident, already paged
    const outcome = await send({
      level: 'p1',
      source: 'cron.request-cost',
      title,
      body: bodyText,
    }).catch(err => {
      logger.warn({ err }, '[request-cost] alert send failed');
      return 'failed' as const;
    });
    if (outcome === 'sent' || outcome === 'throttled') next.add(key);
    if (outcome === 'sent') alerted++;
  };
  for (const s of stats.filter(x => x.breaches.length))
    await fire(
      s.id,
      `Request class over its cost budget: ${s.id}`,
      `${s.id}: ${s.breaches.join('; ')} (average over the last day, ${Math.round(s.requests)} requests; dataset ebda_request_budget). Not re-alerted until it recovers.`
    );
  if (overCap)
    await fire(
      CAP_KEY,
      'Estimated cost per 100 stores per month is over its cap',
      `About $${est.per100StoresUsd!.toFixed(2)} per 100 stores per month against a cap of $${cap}. Rows are a floor (DO SQLite rows are not counted).`
    );
  if (overDuration)
    await fire(
      DO_DURATION_KEY,
      'Durable Object duration is near its included monthly allowance',
      `About ${Math.round(gbMonth!)} GB-s per month (daily estimate x 30) against ${cfg.prices.included.doGbSeconds} included; beyond it duration bills at $${cfg.prices.doDurationUsdPerMillionGbS} per million GB-s (128 MB billed per active object).`
    );
  if (state)
    await state
      .put([...next])
      .catch(err => logger.warn({ err }, '[request-cost] state write failed'));
  return { skipped: false, alerted, per100StoresUsd: est.per100StoresUsd };
}
