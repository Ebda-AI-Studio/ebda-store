/**
 * COST-MEASURE-1217: neurons per million tokens for every Workers AI model the product calls.
 *
 * Source: Cloudflare Workers AI pricing, https://developers.cloudflare.com/workers-ai/platform/pricing/ , read 2026-12-17 (the "Neurons per M
 * input tokens" and "Neurons per M output tokens" columns; 10,000 free neurons per day, $0.011 per 1,000 neurons beyond). Rates change: when this
 * table changes, bump RATE_VERSION. Every row stores the version it was calculated with next to its token counts, so a wrong or outdated rate is
 * recalculated from the tokens later without losing anything.
 *
 * Calibration is a separate step: compare a day of `ai_call_meter` rows with the account's own per-model neurons before trusting the figures.
 */
export const RATE_VERSION = '2026-12-17';

export interface NeuronRate {
  /** Neurons per million input tokens. */
  inPerM: number;
  /**
   * Neurons per million CACHED input tokens, where Cloudflare lists one (only glm-5.3: 23,636, $0.26 per M, against 127,273 for normal input).
   * NOT applied in the calculation: Cloudflare does not document whether the reply's `prompt_tokens` already includes the cached tokens, so a figure
   * with the discount could come out too low. It is kept here so a row can be recalculated once that is known (the row stores its cached tokens).
   */
  cachedInPerM?: number;
  /** Neurons per million output tokens, or null when the model has no output price (embeddings). */
  outPerM: number | null;
}

export const NEURON_RATES: Readonly<Record<string, NeuronRate>> = {
  '@cf/zai-org/glm-5.3': { inPerM: 127273, cachedInPerM: 23636, outPerM: 400000 },
  '@cf/openai/gpt-oss-120b': { inPerM: 31818, outPerM: 68182 },
  '@cf/google/gemma-4-26b-a4b-it': { inPerM: 9091, outPerM: 27273 },
  '@cf/mistralai/mistral-small-3.1-24b-instruct': { inPerM: 31876, outPerM: 50488 },
  '@cf/baai/bge-m3': { inPerM: 1075, outPerM: null },
};

/**
 * Neurons x 1000, from the token counts. NULL (never 0) when a count the model's price needs is unknown, or the model has no rate: those rows are
 * reported as "unknown", not as free.
 */
export function neuronsMilli(
  model: string,
  inputTokens: number | null,
  outputTokens: number | null
): number | null {
  const rate = NEURON_RATES[model];
  if (!rate || inputTokens === null) return null;
  if (rate.outPerM !== null && outputTokens === null) return null;
  const neurons =
    (inputTokens * rate.inPerM + (rate.outPerM === null ? 0 : (outputTokens ?? 0) * rate.outPerM)) /
    1e6;
  return Math.round(neurons * 1000);
}
