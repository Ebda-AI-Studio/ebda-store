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

type Result = { allowed: false } | { allowed: true; inputs: Record<string, unknown> };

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

  if (mode === 'shadow') {
    cfWaitUntil(
      (async () => {
        const allowed = c ? await claim(c, 'shadow') : false;
        logger.info(
          { model, allowed, shard: c?.shard, costMilliNeurons: c?.cost },
          'store_premium_ai_shadow'
        );
      })()
    );
    return { allowed: true, inputs };
  }

  if (mode !== 'enforce' || !q || !c || !(await claim(c, 'enforce'))) {
    return { allowed: false };
  }
  return { allowed: true, inputs: q.inputs };
}
