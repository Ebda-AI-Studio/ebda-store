import { randomUUID } from 'crypto';
import type { meterCall, meterHourlyCall } from '@ebda-src/repo';
import { cfBindings, cfWaitUntil } from '../../cf/bindings';
import logger from '../logger';
import { NEURON_RATES, RATE_VERSION, neuronsMilli } from './neuron-rates';

/**
 * COST-MEASURE-1217: one `ai_call_meter` row per Workers AI model call. Measuring only: nothing reads these rows to refuse or limit anything.
 *
 * Never blocks or fails the AI answer: the write runs after the answer (waitUntil) and every error is swallowed with a warning. It is ONE platform D1
 * insert per model call and no Durable Object call. It is kept apart from `ai_usage` on purpose: every request cap counts `ai_usage` rows.
 *
 * Token counts: a model that returns no count (the embedding model reports none) is stored as NULL, never 0, so its neurons are reported as unknown.
 * Rows are rolled up per day and deleted after 35 days by `ai-call-meter-rollup.ts`.
 */
export type AiCallOutcome = 'ok' | 'failed' | 'refused';

interface AiCallTokens {
  inputTokens: number | null;
  outputTokens: number | null;
  /** Input tokens the reply says came from the prompt cache; null when it says nothing. */
  cachedInputTokens: number | null;
}

const NO_TOKENS: AiCallTokens = { inputTokens: null, outputTokens: null, cachedInputTokens: null };

const count = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : null;

/**
 * The token counts a Workers AI reply carries: `prompt_tokens`/`completion_tokens` (or `input_tokens`/`output_tokens`) and, for the cached input, the
 * OpenAI-shaped `prompt_tokens_details.cached_tokens` or a flat `cached_tokens`. Cloudflare's docs (workers-ai/features/prompt-caching, read 2026-12-17)
 * say cached counts are reported in `usage` but do not name the field, so these are the shapes we look for; a reply with none gives null, never 0.
 */
function tokensOf(reply: unknown): AiCallTokens {
  const r = reply as {
    usage?: Record<string, unknown>;
    result?: { usage?: Record<string, unknown> };
  };
  const u = r?.usage ?? r?.result?.usage;
  if (!u || typeof u !== 'object') return NO_TOKENS;
  const details = u.prompt_tokens_details as Record<string, unknown> | undefined;
  return {
    inputTokens: count(u.prompt_tokens ?? u.input_tokens),
    outputTokens: count(u.completion_tokens ?? u.output_tokens),
    cachedInputTokens: count(details?.cached_tokens ?? u.cached_tokens ?? u.cached_input_tokens),
  };
}

/** The mark on a row whose neurons are an upper bound: cached input was reported, but the docs do not say whether it is inside the input count. */
const CACHED_AT_NORMAL_RATE = 'cached-at-normal-rate';

interface AiCallEntry {
  /** NULL for a platform-owned call (the help index), a store id otherwise. */
  storeId: string | null;
  feature: string;
  model: string;
  outcome: AiCallOutcome;
  /** The reply, for an `ok` call. A `failed` call has no reply: its tokens are unknown. A `refused` call made no model call: zero. */
  reply?: unknown;
}

interface MeterRow extends AiCallTokens {
  storeId: string | null;
  feature: string;
  model: string;
  outcome: AiCallOutcome;
  neuronsMilli: number | null;
  rateVersion: string | null;
  rateNote: string | null;
}

/** The row for one call: pure, so the arithmetic is testable without a database. */
function meterRow(e: AiCallEntry): MeterRow {
  const t: AiCallTokens =
    e.outcome === 'refused'
      ? { inputTokens: 0, outputTokens: 0, cachedInputTokens: null } // known: no model call was made
      : e.outcome === 'failed'
        ? NO_TOKENS // may have been billed: unknown
        : tokensOf(e.reply);
  // Calculated at the NORMAL input rate even when cached input is reported: whether `prompt_tokens` already includes the cached tokens is not
  // documented, so the discount is not applied (the figure can be too high, never too low) and the row says so.
  const neurons = neuronsMilli(e.model, t.inputTokens, t.outputTokens);
  return {
    storeId: e.storeId,
    feature: e.feature,
    model: e.model,
    outcome: e.outcome,
    ...t,
    neuronsMilli: neurons,
    rateVersion: NEURON_RATES[e.model] ? RATE_VERSION : null,
    rateNote:
      t.cachedInputTokens !== null && t.cachedInputTokens > 0 ? CACHED_AT_NORMAL_RATE : null,
  };
}

const HOUR_MS = 3_600_000;

/**
 * The storefront query embeddings share ONE row per store, hour and outcome (the reply carries no token counts, so adding them up loses nothing): one
 * shopper search would otherwise add one row, and this is the one feature whose call count follows shopper traffic. The write is still one D1 statement
 * per uncached search (an upsert that adds 1), but the table grows by at most 24 rows per store per day for it.
 */
const HOURLY_FEATURES: ReadonlySet<string> = new Set(['search-query']);

function hourlyId(row: MeterRow, at: number): string {
  return `h|${row.storeId}|${Math.floor(at / HOUR_MS) * HOUR_MS}|${row.feature}|${row.model}|${row.outcome}`;
}

/** The platform D1 binding; the SQL itself is in the query layer (packages/repo/src/platform/ai-call-meter.ts). */
type D1Like = object;

interface MeterSql {
  meterCall: typeof meterCall;
  meterHourlyCall: typeof meterHourlyCall;
}
let meterSql: MeterSql | undefined;
/**
 * The query layer's meter writes, loaded once and lazily: `@ebda-src/repo` resolves only in the Worker bundle, and the Node build
 * loads this file too (API-NODE-LOAD-1). Once loaded, a write starts in the same tick as the call.
 */
// pq-allow(unused-export): the unit test preloads the query layer so its synchronous reads see the write
export function loadMeterSql(): Promise<MeterSql> {
  // the SETTLED module is cached, never the promise: a promise kept on a module dies with the request that made it (EBDA-API-2H)
  return import('@ebda-src/repo').then(m => (meterSql = m));
}

/** Record one call. Returns at once; the write is detached and cannot throw into the caller. */
export function recordAiCall(e: AiCallEntry): void {
  try {
    const data = meterRow(e);
    const db = (cfBindings() as { PLATFORM_DB?: D1Like } | undefined)?.PLATFORM_DB;
    // No binding, no row: the meter never falls back to Postgres (see the note on `write` below), so this is the one case where a
    // metered call goes unrecorded, and it says so rather than passing silently.
    if (!db) {
      logger.warn({ feature: e.feature }, 'ai_call_meter_no_platform_db');
      return;
    }
    const hourly =
      HOURLY_FEATURES.has(e.feature) &&
      data.storeId !== null &&
      data.inputTokens === null &&
      data.outputTokens === null;
    // The meter writes to the platform D1 and NOWHERE else. It is not a fallback we skipped: this module is imported by every
    // workers-safe caller (the embedding provider, the receipt and tax readers), and a Postgres path here needs
    // `@ebda/database`, which drags pg into a workerd bundle (workers-test/embedding-provider.test.ts fails on it) and adds
    // its load to Worker startup. It is also what the NEON-ZERO ratchet requires of a new file: no `prisma.<x>` anywhere in
    // the Worker source. So with no PLATFORM_DB binding there is no row: the call still runs, and the miss is logged.
    const at = Date.now();
    const send = (sql: MeterSql): Promise<unknown> =>
      hourly
        ? sql.meterHourlyCall(db, {
            id: hourlyId(data, at),
            storeId: data.storeId as string,
            feature: data.feature,
            model: data.model,
            outcome: data.outcome,
            rateVersion: data.rateVersion,
            hourStart: Math.floor(at / HOUR_MS) * HOUR_MS,
          })
        : sql.meterCall(db, {
            id: randomUUID(),
            storeId: data.storeId,
            feature: data.feature,
            model: data.model,
            outcome: data.outcome,
            inputTokens: data.inputTokens,
            outputTokens: data.outputTokens,
            cachedInputTokens: data.cachedInputTokens,
            neuronsMilli: data.neuronsMilli,
            rateVersion: data.rateVersion,
            rateNote: data.rateNote,
            at,
          });
    const write = meterSql ? send(meterSql) : loadMeterSql().then(send);
    cfWaitUntil(
      write.catch(err => {
        logger.warn(
          { err: (err as Error).message, feature: e.feature },
          'ai_call_meter_write_failed'
        );
      })
    );
  } catch (err) {
    logger.warn({ err: (err as Error).message, feature: e.feature }, 'ai_call_meter_write_failed');
  }
}

/** The binding shape every Workers AI caller uses. */
interface WorkersAiLike {
  run(
    model: string,
    inputs: Record<string, unknown>,
    opts?: { signal?: AbortSignal }
  ): Promise<unknown>;
}

/**
 * Run one Workers AI call and meter it (ok with the reply's tokens, or failed). THE way to call a Workers AI binding outside the assistant guard:
 * a source test fails when a model call is made any other way.
 */
export async function meteredAiRun(
  ai: WorkersAiLike,
  meta: { storeId: string | null; feature: string },
  model: string,
  inputs: Record<string, unknown>,
  opts?: { signal?: AbortSignal }
): Promise<unknown> {
  try {
    const out = await ai.run(model, inputs, opts);
    recordAiCall({ ...meta, model, outcome: 'ok', reply: out });
    return out;
  } catch (err) {
    recordAiCall({ ...meta, model, outcome: 'failed' });
    throw err;
  }
}
