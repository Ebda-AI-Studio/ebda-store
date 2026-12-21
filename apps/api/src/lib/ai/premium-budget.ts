import { cfBindings, cfWaitUntil } from '../../cf/bindings';
import logger from '../logger';
import { NEURON_RATES } from './neuron-rates';

const PREMIUM_MODEL = '@cf/zai-org/glm-5.3';
// Explicitly separate the existing lightweight classifier and helper. New models need a reviewed budget decision.
const BASE_MODELS = new Set(['@cf/openai/gpt-oss-120b', '@cf/google/gemma-4-26b-a4b-it']);
// The provider documents this context window and an enforced total completion bound for GLM 5.3.
// https://developers.cloudflare.com/changelog/post/2026-08-28-glm-5-3-workers-ai/
// https://developers.cloudflare.com/workers-ai/models/glm-5.3/
const CONTEXT_TOKENS = 1_048_576;
const CHAT_KEYS = new Set(['messages', 'tools', 'max_tokens', 'temperature', 'reasoning_effort']);
const DAY_MS = 86_400_000;
const SHARDS = 8;
const DEADLINE_MS = 800;

export type PremiumClaim = {
  storeId: string;
  attemptId: string;
  day: number;
  cost: number;
  platformCap: number;
  storeCap: number;
  shard: number;
};

export type PremiumSettle = {
  storeId: string;
  attemptId: string;
  day: number;
  shard: number;
  /** Real provider usage, integer milli-neurons, > 0. */
  actual: number;
};

export type PremiumSettleResult = {
  status: 'refunded' | 'exact' | 'over' | 'duplicate' | 'unknown' | 'stale' | 'invalid';
  refund: number;
  reserved: number;
};

const MAX_TOKENS_SANE = 1_000_000_000;
const wholeTokens = (v: unknown): number | null =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 1 && v <= MAX_TOKENS_SANE ? v : null;

/**
 * Integer milli-neurons to settle a claim at, or null when usage cannot be trusted (then NOTHING is given back).
 * INPUT is the real `prompt_tokens`; OUTPUT is ALWAYS the reserved completion cap, never `completion_tokens`: the docs do not say whether that count
 * includes reasoning tokens (GLM reasons at max effort), so only unused INPUT is refunded (reviewer P1, #1579). The provider enforces the completion
 * bound, so the cap is a true upper bound either way.
 * Trusted = a reply with no error marker, carrying whole-number `prompt_tokens` and `completion_tokens`, both >= 1 (zero is ambiguous: a failed or
 * truncated call). Cached input is charged at the normal rate (an upper bound), the same stance as `ai_call_meter`. Rounded UP: the guard never
 * under-charges. Same formula as the reservation, with real token counts in place of the full context window.
 */
// pq-allow(unused-export): the unit test asserts every doubtful usage shape against this pure function
export function premiumBillableMilliNeurons(
  model: string,
  reply: unknown,
  reservedOutputCap: number
): number | null {
  const rate = NEURON_RATES[model];
  if (model !== PREMIUM_MODEL || !rate?.outPerM || !rate.inPerM) return null;
  const r = reply as {
    error?: unknown;
    errors?: unknown;
    usage?: Record<string, unknown>;
    result?: { usage?: Record<string, unknown> };
  } | null;
  if (!r || typeof r !== 'object' || r.error || r.errors) return null;
  const u = r.usage ?? r.result?.usage;
  if (!u || typeof u !== 'object') return null;
  const input = wholeTokens(u.prompt_tokens ?? u.input_tokens);
  const output = wholeTokens(u.completion_tokens ?? u.output_tokens);
  if (input === null || output === null || wholeTokens(reservedOutputCap) === null) return null;
  return Math.ceil((input * rate.inPerM + reservedOutputCap * rate.outPerM) / 1_000);
}

export function premiumShard(storeId: string): number {
  let hash = 2_166_136_261;
  for (let i = 0; i < storeId.length; i++)
    hash = Math.imul(hash ^ storeId.charCodeAt(i), 16_777_619);
  return (hash >>> 0) % SHARDS;
}

export function premiumShardCap(platformCap: number, shard: number): number {
  return Math.floor(platformCap / SHARDS) + Number(shard < platformCap % SHARDS);
}

function safePositive(raw: unknown): number | null {
  const n = typeof raw === 'string' && /^[0-9]+$/.test(raw) ? Number(raw) : raw;
  return typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? n : null;
}

function intTokenLimit(raw: unknown): number | null {
  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0 && raw <= CONTEXT_TOKENS
    ? raw
    : null;
}

/** Reserve using the full input window (incl. template/tool overhead), with no cached discount. Milli-neurons, rounded up. */
function quote(model: string, inputs: Record<string, unknown>) {
  if (
    model !== PREMIUM_MODEL ||
    !Array.isArray(inputs.messages) ||
    Object.keys(inputs).some(key => !CHAT_KEYS.has(key))
  )
    return null;
  if (
    inputs.tools !== undefined &&
    (!Array.isArray(inputs.tools) || inputs.tools.some(tool => tool?.type !== 'function'))
  )
    return null;
  const output = intTokenLimit(inputs.max_tokens);
  const rate = NEURON_RATES[model];
  if (output === null || !rate?.outPerM || !rate.inPerM) return null;
  const { max_tokens: _legacy, ...rest } = inputs;
  return {
    output,
    cost: Math.ceil((CONTEXT_TOKENS * rate.inPerM + output * rate.outPerM) / 1_000),
    inputs: { ...rest, max_completion_tokens: output },
  };
}

async function claim(c: PremiumClaim, lane: 'shadow' | 'enforce'): Promise<boolean> {
  const ns = cfBindings()?.PREMIUM_AI_BUDGET;
  if (!ns) return false;
  const stub = ns.get(ns.idFromName(`premium-v1:${lane}:${c.shard}`)) as unknown as {
    claim(claim: PremiumClaim): Promise<boolean>;
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return (
      (await Promise.race([
        stub.claim(c),
        new Promise<false>(resolve => {
          timer = setTimeout(() => resolve(false), DEADLINE_MS);
        }),
      ])) === true && c.day === Math.floor(Date.now() / DAY_MS)
    );
  } catch {
    return false;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Settle a claim down to real usage. Never throws; any failure leaves the reservation whole. */
async function settleClaim(
  c: PremiumClaim,
  lane: 'shadow' | 'enforce',
  claimed: Promise<boolean>,
  actual: number
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    if (!(await claimed)) return; // no reservation was made, so nothing to settle
    const ns = cfBindings()?.PREMIUM_AI_BUDGET;
    if (!ns) return;
    const stub = ns.get(ns.idFromName(`premium-v1:${lane}:${c.shard}`)) as unknown as {
      settle(s: PremiumSettle): Promise<PremiumSettleResult>;
    };
    const res = await Promise.race([
      stub.settle({
        storeId: c.storeId,
        attemptId: c.attemptId,
        day: c.day,
        shard: c.shard,
        actual,
      }),
      new Promise<null>(resolve => {
        timer = setTimeout(() => resolve(null), DEADLINE_MS);
      }),
    ]);
    if (!res) {
      logger.warn({ lane }, 'store_premium_ai_settle_timeout');
    } else if (res.status === 'over') {
      // M13: record, clamp, alert. The reservation stays whole; the real usage exceeded the worst-case quote.
      logger.error(
        { lane, reservedMilliNeurons: res.reserved, actualMilliNeurons: actual },
        'store_premium_ai_over_reservation'
      );
    } else {
      logger.info(
        { lane, status: res.status, refundMilliNeurons: res.refund, actualMilliNeurons: actual },
        'store_premium_ai_settle'
      );
    }
  } catch (err) {
    logger.warn({ lane, err: (err as Error).message }, 'store_premium_ai_settle_failed');
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

type Result =
  | { allowed: false }
  | {
      allowed: true;
      inputs: Record<string, unknown>;
      /** Call once with the provider's reply to a SUCCESSFUL attempt: gives back the unused part of the reservation when usage is trusted. */
      settle?: (reply: unknown) => void;
    };

/** An admission is a full day charge; retries independently admit, and late/ambiguous results cannot return capacity. */
export async function admitPremiumAttempt(
  storeId: string | undefined,
  model: string,
  inputs: Record<string, unknown>
): Promise<Result> {
  const mode = process.env.STORE_PREMIUM_AI_BUDGET_MODE ?? 'off';
  if (mode === 'off' || BASE_MODELS.has(model)) return { allowed: true, inputs };

  const q = quote(model, inputs);
  const platformCap = safePositive(process.env.STORE_PREMIUM_AI_PLATFORM_DAILY_MILLI_NEURONS);
  const storeCap = safePositive(process.env.STORE_PREMIUM_AI_STORE_DAILY_MILLI_NEURONS);
  const c =
    storeId && q && platformCap && storeCap && storeCap <= platformCap
      ? {
          storeId,
          attemptId: crypto.randomUUID(),
          day: Math.floor(Date.now() / DAY_MS),
          cost: q.cost,
          platformCap,
          storeCap,
          shard: premiumShard(storeId),
        }
      : null;

  const settleFor =
    (lane: 'shadow' | 'enforce', claimed: Promise<boolean>) =>
    (reply: unknown): void => {
      try {
        if (!c) return;
        const actual = premiumBillableMilliNeurons(model, reply, q?.output ?? 0);
        if (actual === null) return; // missing or ambiguous usage: the reservation stays whole
        cfWaitUntil(settleClaim(c, lane, claimed, actual));
      } catch {
        // never let settling touch the answer
      }
    };

  if (mode === 'shadow') {
    const claimed = c ? claim(c, 'shadow') : Promise.resolve(false);
    cfWaitUntil(
      (async () => {
        const allowed = await claimed;
        logger.info(
          { model, allowed, shard: c?.shard, costMilliNeurons: c?.cost },
          'store_premium_ai_shadow'
        );
      })()
    );
    return { allowed: true, inputs, settle: settleFor('shadow', claimed) };
  }

  if (mode !== 'enforce' || !q || !c || !(await claim(c, 'enforce'))) {
    return { allowed: false };
  }
  return { allowed: true, inputs: q.inputs, settle: settleFor('enforce', Promise.resolve(true)) };
}
