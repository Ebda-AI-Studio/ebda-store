import { prisma } from '@ebda/database';
import { cfWaitUntil } from '../../cf/bindings';
import logger from '../logger';
import { withSavepoint } from '../savepoint';
import { NEURON_RATES, RATE_VERSION, neuronsMilli } from './neuron-rates';

/**
 * COST-MEASURE-1217: one `ai_call_meter` row per Workers AI model call. Measuring only: nothing reads these rows to refuse or limit anything.
 *
 * Never blocks or fails the AI answer: the write runs after the answer (waitUntil) and every error is swallowed with a warning. It is ONE platform D1
 * insert per model call and no Durable Object call. It is kept apart from `ai_usage` on purpose: every request cap counts `ai_usage` rows.
 *
 * Token counts: a model that returns no count (the embedding model reports none) is stored as NULL, never 0, so its neurons are reported as unknown.
 */
export type AiCallOutcome = 'ok' | 'failed' | 'refused';

export interface AiCallTokens {
  inputTokens: number | null;
  outputTokens: number | null;
}

const count = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : null;

/** The token counts a Workers AI reply carries (OpenAI-shaped `prompt_tokens`/`completion_tokens`, or `input_tokens`/`output_tokens`), else nulls. */
export function tokensOf(reply: unknown): AiCallTokens {
  const r = reply as {
    usage?: Record<string, unknown>;
    result?: { usage?: Record<string, unknown> };
  };
  const u = r?.usage ?? r?.result?.usage;
  if (!u || typeof u !== 'object') return { inputTokens: null, outputTokens: null };
  return {
    inputTokens: count(u.prompt_tokens ?? u.input_tokens),
    outputTokens: count(u.completion_tokens ?? u.output_tokens),
  };
}

export interface AiCallEntry {
  /** NULL for a platform-owned call (the help index), a store id otherwise. */
  storeId: string | null;
  feature: string;
  model: string;
  outcome: AiCallOutcome;
  /** The reply, for an `ok` call. A `failed` call has no reply: its tokens are unknown. A `refused` call made no model call: zero. */
  reply?: unknown;
}

/** The row for one call: pure, so the arithmetic is testable without a database. */
export function meterRow(e: AiCallEntry): {
  storeId: string | null;
  feature: string;
  model: string;
  outcome: AiCallOutcome;
  inputTokens: number | null;
  outputTokens: number | null;
  neuronsMilli: number | null;
  rateVersion: string | null;
} {
  const t: AiCallTokens =
    e.outcome === 'refused'
      ? { inputTokens: 0, outputTokens: 0 } // known: no model call was made
      : e.outcome === 'failed'
        ? { inputTokens: null, outputTokens: null } // may have been billed: unknown
        : tokensOf(e.reply);
  const neurons = neuronsMilli(e.model, t.inputTokens, t.outputTokens);
  return {
    storeId: e.storeId,
    feature: e.feature,
    model: e.model,
    outcome: e.outcome,
    ...t,
    neuronsMilli: neurons,
    rateVersion: NEURON_RATES[e.model] ? RATE_VERSION : null,
  };
}

/** Record one call. Returns at once; the write is detached and cannot throw into the caller. */
export function recordAiCall(e: AiCallEntry): void {
  try {
    const data = meterRow(e);
    cfWaitUntil(
      withSavepoint(() => prisma.aiCallMeter.create({ data })).catch(err => {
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
export interface WorkersAiLike {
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
