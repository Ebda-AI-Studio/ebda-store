/**
 * COST-MEASURE-1217 / COST-BOUNDED-1216: `ai_call_meter` never grows without a ceiling.
 *
 * Finished Cairo days are rolled up into ONE row per store + day + feature + model + rate version (`ai_call_meter_daily`: calls, calls with unknown
 * tokens, input, output, cached input, neurons), and raw rows older than 35 days are deleted, in batches. It rides the existing daily retention job
 * (`search-log-purge-daily`), not a new cron.
 *
 * Safe to run twice: a roll-up row is REWRITTEN from the raw rows (its id is the key spelled out and the upsert sets, never adds), so a second run
 * changes nothing. A day is rolled up again for three days after it ends (a straggling write lands in it), and a run that was missed rolls up from
 * the last rolled day on. Raw rows are deleted only after every store of the run was rolled up, and never past the start of the last rolled day, so
 * a failure never loses a row. One failing store never stops the rest: it is counted and the run reports it at the end.
 */
import { regionDayStart, regionDayStartOffset } from '@ebda/shared';
import { cfBindings } from '../cf/bindings';
import logger from '../lib/logger';

/** Raw rows older than this are deleted (their days are in the roll-up). */
const RAW_RETENTION_DAYS = 35;
const RESETTLE_DAYS = 3;
const DELETE_BATCH = 500;
const MAX_DELETE_BATCHES = 40;

/** The platform D1 binding; the SQL is in the query layer (packages/repo/src/platform/ai-call-meter.ts). */
interface Stmt {
  bind(...v: unknown[]): Stmt;
  all<T>(): Promise<{ results?: T[] }>;
  first<T>(): Promise<T | null>;
  run(): Promise<{ meta?: { changes?: number } }>;
}
interface RollupDb {
  prepare(sql: string): Stmt;
  batch(stmts: Stmt[]): Promise<unknown[]>;
}

interface DayRow {
  storeId: string | null;
  feature: string;
  model: string;
  rateVersion: string;
  calls: number;
  unknownCalls: number;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  neuronsMilli: number;
  upperBoundCalls: number;
}

export interface RollupResult {
  days: number;
  rows: number;
  deleted: number;
  failedStores: number;
}

/** The Cairo day (YYYY-MM-DD) that starts at this instant; the day's start and the next day's start are its bounds. */
export const cairoDay = (start: Date): string => {
  const f = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  // the start of a Cairo day is local midnight: read it a minute later so a DST edge cannot name the day before
  return f.format(new Date(start.getTime() + 60_000));
};

const rowId = (r: Pick<DayRow, 'storeId' | 'feature' | 'model' | 'rateVersion'>, day: string) =>
  `${r.storeId ?? 'platform'}|${day}|${r.feature}|${r.model}|${r.rateVersion}`;

export async function rollUpAiCallMeter(
  now: Date = new Date(),
  db: RollupDb | undefined = (cfBindings() as { PLATFORM_DB?: RollupDb } | undefined)?.PLATFORM_DB
): Promise<RollupResult> {
  if (!db) throw new Error('platform database is not available');
  // lazy: `@ebda-src/repo` resolves only in the Worker bundle, and the Node build loads this file (API-NODE-LOAD-1)
  const {
    deleteMeterCallsBefore,
    lastMeterDay,
    meterDayTotals,
    oldestMeterCallAt,
    upsertMeterDayRows,
  } = await import('@ebda-src/repo');
  const result: RollupResult = { days: 0, rows: 0, deleted: 0, failedStores: 0 };
  const todayStart = regionDayStart(now);

  // where to start: the last rolled day (so a missed run catches up) but never later than RESETTLE_DAYS back; the first run starts at the oldest raw row
  const lastDay = await lastMeterDay(db);
  const oldestAt = await oldestMeterCallAt(db);
  const settleStart = regionDayStartOffset(todayStart, -RESETTLE_DAYS);
  let from: Date;
  if (lastDay) {
    // the earlier of the last rolled day (a missed run catches up) and the settle window
    const lastStart = regionDayStart(new Date(`${lastDay}T12:00:00Z`));
    from = lastStart.getTime() < settleStart.getTime() ? lastStart : settleStart;
  } else if (oldestAt != null) {
    from = regionDayStart(new Date(oldestAt));
  } else {
    return result; // nothing to roll up, nothing to delete
  }

  let lastRolledStart = from;
  const failed = new Set<string>();
  for (let start = from; start.getTime() < todayStart.getTime(); ) {
    const end = regionDayStartOffset(start, 1);
    const day = cairoDay(start);
    const agg: DayRow[] = await meterDayTotals(db, start.getTime(), end.getTime());
    const byStore = new Map<string, DayRow[]>();
    for (const r of agg)
      byStore.set(r.storeId ?? 'platform', [...(byStore.get(r.storeId ?? 'platform') ?? []), r]);
    for (const [store, rows] of byStore) {
      try {
        await upsertMeterDayRows(
          db,
          rows.map(r => ({ ...r, id: rowId(r, day), day })),
          now.getTime()
        );
        result.rows += rows.length;
      } catch (err) {
        failed.add(store);
        logger.warn(
          { err: (err as Error).message, store, day },
          'ai_call_meter_rollup_store_failed'
        );
      }
    }
    result.days++;
    lastRolledStart = start;
    start = end;
  }
  result.failedStores = failed.size;

  // delete raw rows only when every store rolled up, only rows older than the retention, and never from the start of the last rolled day on
  if (failed.size === 0) {
    // whole Cairo days only, so a later catch-up never re-rolls a half-deleted day
    const cutoff = Math.min(
      regionDayStartOffset(todayStart, -RAW_RETENTION_DAYS).getTime(),
      lastRolledStart.getTime()
    );
    for (let i = 0; i < MAX_DELETE_BATCHES; i++) {
      const n = await deleteMeterCallsBefore(db, cutoff, DELETE_BATCH);
      result.deleted += n;
      if (n < DELETE_BATCH) break;
    }
  }
  return result;
}
