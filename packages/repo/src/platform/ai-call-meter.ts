/**
 * The platform AI call meter's SQL (ai_call_meter, ai_call_meter_daily on the platform D1). The API's meter, its daily roll-up and the
 * neuron report call these; no SQL for these tables lives outside the query layer (register row 933). No imports: the API loads this
 * through `@ebda-src/repo` from workerd callers such as the embedding provider.
 */

interface Stmt {
  bind(...v: unknown[]): Stmt;
  all<T>(): Promise<{ results?: T[] }>;
  first<T>(): Promise<T | null>;
  run(): Promise<{ meta?: { changes?: number } }>;
}
interface Db {
  prepare(sql: string): Stmt;
  batch(stmts: Stmt[]): Promise<unknown[]>;
}

export interface AiCallMeterHourlyRow {
  id: string;
  storeId: string;
  feature: string;
  model: string;
  outcome: string;
  rateVersion: string | null;
  hourStart: number;
}

export interface AiCallMeterRow {
  id: string;
  storeId: string | null;
  feature: string;
  model: string;
  outcome: string;
  inputTokens: number | null;
  outputTokens: number | null;
  cachedInputTokens: number | null;
  neuronsMilli: number | null;
  rateVersion: string | null;
  rateNote: string | null;
  at: number;
}

/** One call folded into its store's hourly row (features metered by count only). */
export async function meterHourlyCall(d1: unknown, r: AiCallMeterHourlyRow): Promise<void> {
  await (d1 as Db)
    .prepare(
      `INSERT INTO ai_call_meter (id, store_id, feature, model, outcome, rate_version, calls, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, ?7)
       ON CONFLICT(id) DO UPDATE SET calls = calls + 1`
    )
    .bind(r.id, r.storeId, r.feature, r.model, r.outcome, r.rateVersion, r.hourStart)
    .run();
}

/** One call as its own row, with its tokens and neurons. */
export async function meterCall(d1: unknown, r: AiCallMeterRow): Promise<void> {
  await (d1 as Db)
    .prepare(
      `INSERT INTO ai_call_meter (id, store_id, feature, model, outcome, input_tokens, output_tokens, cached_input_tokens,
                                  neurons_milli, rate_version, rate_note, calls, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 1, ?12)`
    )
    .bind(
      r.id,
      r.storeId,
      r.feature,
      r.model,
      r.outcome,
      r.inputTokens,
      r.outputTokens,
      r.cachedInputTokens,
      r.neuronsMilli,
      r.rateVersion,
      r.rateNote,
      r.at
    )
    .run();
}

export interface AiCallMeterDayRow {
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

/** The last rolled-up day (YYYY-MM-DD), optionally only from `fromDay` on; null when none. */
export async function lastMeterDay(d1: unknown, fromDay?: string): Promise<string | null> {
  const db = d1 as Db;
  const row =
    fromDay === undefined
      ? await db
          .prepare(`SELECT MAX(day) AS day FROM ai_call_meter_daily`)
          .bind()
          .first<{ day: string | null }>()
      : await db
          .prepare(`SELECT MAX(day) AS day FROM ai_call_meter_daily WHERE day >= ?1`)
          .bind(fromDay)
          .first<{ day: string | null }>();
  return row?.day ?? null;
}

/** When the oldest raw row was written (ms), or null when there are none. */
export async function oldestMeterCallAt(d1: unknown): Promise<number | null> {
  const row = await (d1 as Db)
    .prepare(`SELECT MIN(created_at) AS at FROM ai_call_meter`)
    .bind()
    .first<{ at: number | null }>();
  return row?.at ?? null;
}

/** The raw rows written in [from, to), summed per store, feature, model and rate version. */
export async function meterDayTotals(
  d1: unknown,
  from: number,
  to: number
): Promise<AiCallMeterDayRow[]> {
  return (
    (
      await (d1 as Db)
        .prepare(
          `SELECT store_id AS storeId, feature, model, COALESCE(rate_version, 'none') AS rateVersion,
    COALESCE(SUM(calls), 0) AS calls,
    COALESCE(SUM(CASE WHEN neurons_milli IS NULL THEN calls ELSE 0 END), 0) AS unknownCalls,
    COALESCE(SUM(input_tokens), 0) AS inputTokens, COALESCE(SUM(output_tokens), 0) AS outputTokens,
    COALESCE(SUM(cached_input_tokens), 0) AS cachedInputTokens, COALESCE(SUM(neurons_milli), 0) AS neuronsMilli,
    COALESCE(SUM(CASE WHEN rate_note IS NOT NULL THEN calls ELSE 0 END), 0) AS upperBoundCalls
  FROM ai_call_meter WHERE created_at >= ?1 AND created_at < ?2
  GROUP BY store_id, feature, model, COALESCE(rate_version, 'none')`
        )
        .bind(from, to)
        .all<AiCallMeterDayRow>()
    ).results ?? []
  );
}

/** Write one store's day rows in one batch; a later run for the same day replaces them. */
export async function upsertMeterDayRows(
  d1: unknown,
  rows: ReadonlyArray<AiCallMeterDayRow & { id: string; day: string }>,
  updatedAt: number
): Promise<void> {
  const db = d1 as Db;
  await db.batch(
    rows.map(r =>
      db
        .prepare(
          `INSERT INTO ai_call_meter_daily
  (id, store_id, day, feature, model, rate_version, calls, unknown_calls, input_tokens, output_tokens, cached_input_tokens, neurons_milli, upper_bound_calls, updated_at)
  VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
  ON CONFLICT(id) DO UPDATE SET
    calls = excluded.calls, unknown_calls = excluded.unknown_calls, input_tokens = excluded.input_tokens, output_tokens = excluded.output_tokens,
    cached_input_tokens = excluded.cached_input_tokens, neurons_milli = excluded.neurons_milli, upper_bound_calls = excluded.upper_bound_calls,
    updated_at = excluded.updated_at`
        )
        .bind(
          r.id,
          r.storeId,
          r.day,
          r.feature,
          r.model,
          r.rateVersion,
          r.calls,
          r.unknownCalls,
          r.inputTokens,
          r.outputTokens,
          r.cachedInputTokens,
          r.neuronsMilli,
          r.upperBoundCalls,
          updatedAt
        )
    )
  );
}

/** Delete up to `limit` raw rows written before `cutoff` (ms); returns how many went. */
export async function deleteMeterCallsBefore(
  d1: unknown,
  cutoff: number,
  limit: number
): Promise<number> {
  const n = Math.max(1, Math.floor(limit));
  const out = await (d1 as Db)
    .prepare(
      `DELETE FROM ai_call_meter WHERE id IN (SELECT id FROM ai_call_meter WHERE created_at < ?1 LIMIT ?2)`
    )
    .bind(cutoff, n)
    .run();
  return out.meta?.changes ?? 0;
}

export interface AiCallMeterStoreMonthRow {
  storeId: string | null;
  model: string;
  calls: number;
  knownMilli: number;
  unknownCalls: number;
}

/** Rolled-up days in [fromDay, toDay], per store and model, at most `limit` rows. */
export async function meterRolledStoreModels(
  d1: unknown,
  fromDay: string,
  toDay: string,
  limit: number,
  /** One store only (the pre-call allowance check, PLAN-AI-1); omitted = every store (the report). */
  storeId?: string
): Promise<AiCallMeterStoreMonthRow[]> {
  return (
    (
      await (d1 as Db)
        .prepare(
          `SELECT store_id AS storeId, model, SUM(calls) AS calls, SUM(neurons_milli) AS knownMilli, SUM(unknown_calls) AS unknownCalls
             FROM ai_call_meter_daily WHERE day >= ?1 AND day <= ?2 AND (?4 IS NULL OR store_id = ?4)
            GROUP BY store_id, model LIMIT ?3`
        )
        .bind(fromDay, toDay, limit, storeId ?? null)
        .all<AiCallMeterStoreMonthRow>()
    ).results ?? []
  );
}

/** Raw rows written in [from, to) (ms), per store and model, at most `limit` rows. */
export async function meterRawStoreModels(
  d1: unknown,
  from: number,
  to: number,
  limit: number,
  /** One store only (the pre-call allowance check, PLAN-AI-1); omitted = every store (the report). */
  storeId?: string
): Promise<AiCallMeterStoreMonthRow[]> {
  return (
    (
      await (d1 as Db)
        .prepare(
          `SELECT store_id AS storeId, model, COALESCE(SUM(calls), 0) AS calls,
                  COALESCE(SUM(neurons_milli), 0) AS knownMilli,
                  COALESCE(SUM(CASE WHEN neurons_milli IS NULL THEN calls ELSE 0 END), 0) AS unknownCalls
             FROM ai_call_meter
            WHERE created_at >= ?1 AND created_at < ?2 AND (?4 IS NULL OR store_id = ?4)
            GROUP BY store_id, model
            LIMIT ?3`
        )
        .bind(from, to, limit, storeId ?? null)
        .all<AiCallMeterStoreMonthRow>()
    ).results ?? []
  );
}
