/**
 * COST-MEASURE-1217: the read-only super-admin report of Workers AI neurons, month to date (Cairo month), per store and per plan.
 *
 * It exists to answer one question before any allowance is chosen: what does a real store of each plan use in a month. Nothing here limits,
 * refuses or warns anything, and no merchant sees it. Neurons come from `ai_call_meter` (calculated at write time from the tokens and the rate table
 * of the row's rate version). A call whose token count the model did not return has NULL neurons: it is counted in `unknownCalls`, never as zero, and
 * a store with unknown calls is flagged so its figure is read as "at least".
 */
import {
  regionDayStart,
  regionDayStartOffset,
  regionMonthStart,
  regionYearMonth,
} from '@ebda/shared';
import { cairoDay } from './ai-call-meter-rollup';
import { cfBindings } from '../cf/bindings';
import { getEntitlements } from './plan-entitlements';

/** One store's month, from the SQL aggregate. */
export interface StoreMonthRow {
  storeId: string | null;
  model: string;
  calls: number;
  knownMilli: number;
  unknownCalls: number;
}

export interface StoreNeurons {
  storeId: string | null;
  plan: string | null;
  neurons: number;
  calls: number;
  /** Calls with unknown tokens: their neurons are NOT in `neurons`. */
  unknownCalls: number;
  byModel: Record<string, number>;
}

export interface PlanNeurons {
  plan: string | null;
  stores: number;
  totalNeurons: number;
  medianNeurons: number;
  highestNeurons: number;
  highestStoreId: string | null;
  unknownCalls: number;
}

export interface AiNeuronReport {
  month: string;
  since: string;
  stores: StoreNeurons[];
  plans: PlanNeurons[];
  totalNeurons: number;
  /** Platform-owned calls (no store): the help index and embeddings made outside any store scope. */
  platformNeurons: number;
  unknownCalls: number;
  /** The aggregate hit its row limit: the report is partial. */
  truncated: boolean;
}

const ROW_LIMIT = 20_000;
const round = (milli: number): number => Math.round(milli) / 1000;

export function median(values: number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** Pure: the per-store and per-plan figures from the SQL rows and a plan lookup. */
export function summarise(
  rows: StoreMonthRow[],
  planOf: Map<string, string | null>,
  month: string,
  since: Date,
  truncated: boolean
): AiNeuronReport {
  const byStore = new Map<
    string,
    { milli: number; calls: number; unknown: number; models: Record<string, number> }
  >();
  let platformMilli = 0;
  let unknownCalls = 0;
  for (const r of rows) {
    unknownCalls += r.unknownCalls;
    if (r.storeId === null) {
      platformMilli += r.knownMilli;
      continue;
    }
    const s = byStore.get(r.storeId) ?? { milli: 0, calls: 0, unknown: 0, models: {} };
    s.milli += r.knownMilli;
    s.calls += r.calls;
    s.unknown += r.unknownCalls;
    s.models[r.model] = (s.models[r.model] ?? 0) + r.knownMilli;
    byStore.set(r.storeId, s);
  }
  const stores: StoreNeurons[] = [...byStore].map(([storeId, s]) => ({
    storeId,
    plan: planOf.get(storeId) ?? null,
    neurons: round(s.milli),
    calls: s.calls,
    unknownCalls: s.unknown,
    byModel: Object.fromEntries(Object.entries(s.models).map(([m, v]) => [m, round(v)])),
  }));
  stores.sort((a, b) => b.neurons - a.neurons);
  const plans = new Map<string | null, StoreNeurons[]>();
  for (const s of stores) plans.set(s.plan, [...(plans.get(s.plan) ?? []), s]);
  const planRows: PlanNeurons[] = [...plans].map(([plan, list]) => {
    const top = list[0]!; // `stores` is sorted high to low
    return {
      plan,
      stores: list.length,
      totalNeurons: Math.round(list.reduce((n, s) => n + s.neurons, 0) * 1000) / 1000,
      medianNeurons: median(list.map(s => s.neurons)),
      highestNeurons: top.neurons,
      highestStoreId: top.storeId,
      unknownCalls: list.reduce((n, s) => n + s.unknownCalls, 0),
    };
  });
  return {
    month,
    since: since.toISOString(),
    stores,
    plans: planRows.sort((a, b) => b.totalNeurons - a.totalNeurons),
    totalNeurons: Math.round(stores.reduce((n, s) => n + s.neurons, 0) * 1000) / 1000,
    platformNeurons: round(platformMilli),
    unknownCalls,
    truncated,
  };
}

type D1Like = {
  prepare(sql: string): {
    bind(...v: unknown[]): {
      all<T>(): Promise<{ results?: T[] }>;
      first<T>(): Promise<T | null>;
    };
  };
};

/**
 * The month from the rolled-up days (up to the last rolled day) plus the raw rows from the day after it, so the same month gives the same totals
 * before and after the roll-up deletes its raw rows.
 */
async function readRows(
  since: Date,
  until: Date
): Promise<{ rows: StoreMonthRow[]; truncated: boolean }> {
  const db = (cfBindings() as { PLATFORM_DB?: D1Like } | undefined)?.PLATFORM_DB;
  if (!db) throw new Error('platform database is not available');
  const firstDay = cairoDay(since);
  const last = await db
    .prepare(`SELECT MAX(day) AS day FROM ai_call_meter_daily WHERE day >= ?1`)
    .bind(firstDay)
    .first<{ day: string | null }>();
  const rawFrom = last?.day
    ? regionDayStartOffset(regionDayStart(new Date(`${last.day}T12:00:00Z`)), 1)
    : since;
  const rolled = last?.day
    ? ((
        await db
          .prepare(
            `SELECT store_id AS storeId, model, SUM(calls) AS calls, SUM(neurons_milli) AS knownMilli, SUM(unknown_calls) AS unknownCalls
               FROM ai_call_meter_daily WHERE day >= ?1 AND day <= ?2
              GROUP BY store_id, model LIMIT ?3`
          )
          .bind(firstDay, last.day, ROW_LIMIT + 1)
          .all<StoreMonthRow>()
      ).results ?? [])
    : [];
  const raw =
    (
      await db
        .prepare(
          `SELECT store_id AS storeId, model, COALESCE(SUM(calls), 0) AS calls,
                  COALESCE(SUM(neurons_milli), 0) AS knownMilli,
                  COALESCE(SUM(CASE WHEN neurons_milli IS NULL THEN calls ELSE 0 END), 0) AS unknownCalls
             FROM ai_call_meter
            WHERE created_at >= ?1 AND created_at < ?2
            GROUP BY store_id, model
            LIMIT ?3`
        )
        .bind(rawFrom.getTime(), until.getTime(), ROW_LIMIT + 1)
        .all<StoreMonthRow>()
    ).results ?? [];
  return {
    rows: [...rolled.slice(0, ROW_LIMIT), ...raw.slice(0, ROW_LIMIT)],
    truncated: rolled.length > ROW_LIMIT || raw.length > ROW_LIMIT,
  };
}

interface Deps {
  rows: (since: Date, until: Date) => Promise<{ rows: StoreMonthRow[]; truncated: boolean }>;
  plan: (storeId: string) => Promise<string | null>;
}

const defaultDeps: Deps = {
  rows: readRows,
  // the plan the store is SUBSCRIBED to, as the plan caps report reads it
  plan: async storeId => (await getEntitlements(storeId))?.subscribedPlanCode ?? null,
};

/** Month to date in the Cairo month of `now`. A store whose plan cannot be read is listed under plan null, not dropped. */
export async function aiNeuronReport(
  now: Date = new Date(),
  deps: Deps = defaultDeps,
  concurrency = 4
): Promise<AiNeuronReport> {
  const month = regionYearMonth(now);
  const since = regionMonthStart(month);
  const { rows, truncated } = await deps.rows(since, new Date(now.getTime() + 1));
  const ids = [...new Set(rows.map(r => r.storeId).filter((s): s is string => s !== null))];
  const planOf = new Map<string, string | null>();
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, ids.length) }, async () => {
      while (next < ids.length) {
        const id = ids[next++]!;
        planOf.set(id, await deps.plan(id).catch(() => null));
      }
    })
  );
  return summarise(rows, planOf, month, since, truncated);
}
