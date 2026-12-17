/**
 * COST-LIMITS-1216 (1): the assistant spends at most `config.aiDailyTokenBudgetPerStore` (200,000) OUTPUT tokens per store per UTC day, and the
 * limit is checked before EVERY model call, not once per turn. The vendored loop (packages/shared foundation) cannot be edited here, so the
 * enforcement lives in the model guard (`ai-guard.ts` `runInTime`, the one place a model call is made): it asks this meter first.
 *
 * What counts: the output tokens the ledger already holds for feature `assistant` today (read ONCE per turn), plus what this turn has spent so far.
 * A regenerate or an empty-reply retry is a model call like any other, so it is counted by the same meter and by a per-turn call cap (the loop's
 * own 7 calls + the language classifier = 8). A call that failed or timed out is charged a flat `FAILED_CALL_TOKENS` (it may have been billed) and
 * recorded by the route, so a failing turn cannot loop for free.
 * At the cap the merchant gets a friendly Arabic or English sentence and an upgrade chip; the storefront and every other AI feature keep working
 * (they have their own budget in services/ai.service.ts).
 */
import type { Segment } from '@ebda/shared/smart-layer';
import { prisma } from '@ebda/database';
import { config } from '../config';
import logger from '../lib/logger';

/** One turn: the engine's 7 model calls + the language classifier. A regenerate or retry beyond this is refused. */
// pq-allow(unused-export): asserted by the cost-ceiling unit tests
export const MAX_MODEL_CALLS_PER_TURN = 8;
/** What a call that threw or timed out is charged (the engine asks for 700 tokens per call). */
export const FAILED_CALL_TOKENS = 700;
/** The capability whose screen compares the plans (the upgrade chip). */
// pq-allow(unused-export): asserted by the cost-ceiling unit tests
export const UPGRADE_CAPABILITY = 'billing.plans-compare';

export class AssistantCapReached extends Error {
  constructor(readonly why: 'tokens' | 'calls') {
    super(`assistant cap reached: ${why}`);
  }
}

export type TurnMeter = {
  /** Called before every model call; throws AssistantCapReached when the day's tokens or the turn's calls are used up. */
  before(): void;
  /** The output tokens a finished call reported. */
  add(outputTokens: number): void;
  /** A call that threw or timed out. */
  failed(): void;
  /** True once a call was refused. */
  readonly capHit: boolean;
  /** Tokens charged for failed calls this turn (the route records them in the ledger). */
  readonly failedTokens: number;
  /** True when the day's budget is already used before the turn starts. */
  readonly exhausted: boolean;
};

// pq-allow(unused-export): asserted by the cost-ceiling unit tests
export const dailyOutputCap = (): number => config.aiDailyTokenBudgetPerStore;

// pq-allow(unused-export): asserted by the cost-ceiling unit tests
export function newTurnMeter(
  usedToday: number,
  cap: number = dailyOutputCap(),
  maxCalls: number = MAX_MODEL_CALLS_PER_TURN
): TurnMeter {
  let spent = 0;
  let calls = 0;
  let failedTokens = 0;
  let capHit = false;
  const over = (): boolean => usedToday + spent >= cap;
  return {
    before() {
      if (over()) {
        capHit = true;
        throw new AssistantCapReached('tokens');
      }
      if (calls >= maxCalls) {
        capHit = true;
        throw new AssistantCapReached('calls');
      }
      calls++;
    },
    add(n) {
      spent += Number.isFinite(n) && n > 0 ? n : 0;
    },
    failed() {
      spent += FAILED_CALL_TOKENS;
      failedTokens += FAILED_CALL_TOKENS;
    },
    get capHit() {
      return capHit;
    },
    get failedTokens() {
      return failedTokens;
    },
    get exhausted() {
      return over();
    },
  };
}

/** The output tokens the assistant used today (UTC day), from the same `ai_usage` ledger as every AI feature. A read error counts as 0 (the per-turn cap still bounds the turn). */
// pq-allow(unused-export): asserted by the cost-ceiling unit tests
export async function assistantOutputToday(storeId: string): Promise<number> {
  const since = new Date();
  since.setUTCHours(0, 0, 0, 0);
  try {
    const r = await prisma.aiUsage.aggregate({
      where: { storeId, feature: 'assistant', createdAt: { gte: since }, cachedHit: false },
      _sum: { outputTokens: true },
    });
    return r._sum.outputTokens ?? 0;
  } catch (err) {
    logger.warn({ err: (err as Error).message }, 'assistant_token_budget_read_failed');
    return 0;
  }
}

export async function openTurnMeter(storeId: string): Promise<TurnMeter> {
  return newTurnMeter(await assistantOutputToday(storeId));
}

// pq-allow(unused-export): asserted by the cost-ceiling unit tests
export const CAP_TEXT = {
  ar: 'وصلت للحد اليومي من استخدام المساعد. هيرجع يشتغل بكرة، وباقي الذكاء الاصطناعي في المتجر شغال عادي. لو محتاج حد أكبر، شوف الباقات: ',
  en: 'You have reached the assistant daily limit. It works again tomorrow, and the rest of the store AI keeps working. If you need a higher limit, see the plans: ',
} as const;

/** The sentence plus the upgrade chip (the chip only when the capability is in the registry). */
export function capSegments(
  locale: 'ar' | 'en',
  caps: {
    get(
      id: string
    ): { id: string; title: Record<'ar' | 'en', string>; appPaths: string[] } | undefined;
  }
): Segment[] {
  const cap = caps.get(UPGRADE_CAPABILITY);
  const text: Segment = { kind: 'text', text: CAP_TEXT[locale] };
  if (!cap?.appPaths[0]) return [text];
  return [
    text,
    { kind: 'cap', capabilityId: cap.id, label: cap.title[locale], appPath: cap.appPaths[0] },
  ];
}
