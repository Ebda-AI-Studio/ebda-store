/**
 * COST-LIMITS-1216 (1): the assistant spends at most `config.aiDailyTokenBudgetPerStore` (200,000) OUTPUT tokens per store per UTC day, and the
 * limit is checked before EVERY model call, not once per turn. The vendored loop (packages/shared foundation) cannot be edited here, so the
 * enforcement lives in the model guard (`ai-guard.ts` `runInTime`, the one place a model call is made): it asks this meter first.
 *
 * What counts: the output tokens the ledger already holds for feature `assistant` today (read ONCE per turn), plus what this turn has spent so far.
 * A regenerate or an empty-reply retry is a model call like any other, so it is counted by the same meter and by a per-turn call cap (the loop's
 * own 7 calls + the language classifier = 8). A call that failed or timed out is charged a flat `FAILED_CALL_TOKENS` (it may have been billed) and
 * recorded by the route, so a failing turn cannot loop for free.
 * At the cap the merchant gets a friendly Arabic or English sentence (no upgrade link: no plan raises this cap today); the storefront and every other AI feature keep working
 * (they have their own budget in services/ai.service.ts).
 */
import type { Segment } from '@ebda/shared/smart-layer';
import { aiTokensToday } from '../services/ai.service';
import { reserveTurn } from './turn-reservation';
import { config } from '../config';
import logger from '../lib/logger';

/** One turn: the engine's 7 model calls + the language classifier. A regenerate or retry beyond this is refused. */
// pq-allow(unused-export): asserted by the cost-ceiling unit tests
export const MAX_MODEL_CALLS_PER_TURN = 8;
/** What a call that threw or timed out is charged (the engine asks for 700 tokens per call). */
export const FAILED_CALL_TOKENS = 700;
export class AssistantCapReached extends Error {
  constructor(readonly why: 'tokens' | 'calls') {
    super(`assistant cap reached: ${why}`);
  }
}

/** Output tokens one turn may still spend when the day's usage cannot be read. */
// pq-allow(unused-export): asserted by the cost-ceiling unit tests
export const LEDGER_READ_FAILED_ALLOWANCE_TOKENS = 3_000;

export type TurnMeter = {
  /** Give back this turn's shared reservation (idempotent, never throws); a no-op for a meter built without one. */
  release(): Promise<void>;
  /** The client went away: no further model call is made this turn (not a cap refusal, nothing is shown for it). */
  abort(): void;
  /** Called before every model call; throws AssistantCapReached when the day's tokens or the turn's calls are used up. */
  before(): void;
  /** The output tokens a finished call reported. */
  add(outputTokens: number): void;
  /** A call that threw or timed out. */
  failed(): void;
  /** True once a call was refused. */
  readonly capHit: boolean;
  /** Which limit refused the first call: the day's tokens or the turn's calls (the merchant gets a different sentence). */
  readonly capKind: 'tokens' | 'calls' | 'busy' | null;
  /** Why the turn is refused before it starts, or null: the day is used up ('tokens'), or only the store's other running questions fill it ('busy'). */
  readonly refusalKind: 'tokens' | 'busy' | null;
  /** A finished answer came back this turn (a later refused call must not replace it). */
  answered(): void;
  readonly hasAnswer: boolean;
  /** Tokens charged for failed calls this turn (the route records them in the ledger). */
  readonly failedTokens: number;
  /** Output tokens billed by calls that came back (every call of the turn, the scope classifier included). */
  readonly billedTokens: number;
  /** True when the day's budget is already used before the turn starts. */
  readonly exhausted: boolean;
};

// pq-allow(unused-export): asserted by the cost-ceiling unit tests
export const dailyOutputCap = (): number => config.aiDailyTokenBudgetPerStore;

// pq-allow(unused-export): asserted by the cost-ceiling unit tests
export function newTurnMeter(
  usedToday: number,
  cap: number = dailyOutputCap(),
  maxCalls: number = MAX_MODEL_CALLS_PER_TURN,
  release: () => Promise<void> = async () => undefined,
  othersTokens: number = 0
): TurnMeter {
  let spent = 0;
  let calls = 0;
  let failedTokens = 0;
  let billed = 0;
  let capHit = false;
  let capKind: 'tokens' | 'calls' | 'busy' | null = null;
  let hasAnswer = false;
  let aborted = false;
  const over = (): boolean => usedToday + othersTokens + spent >= cap;
  // only the other running questions' reservations push it over: the day itself still has room
  const kind = (): 'tokens' | 'busy' => (usedToday + spent >= cap ? 'tokens' : 'busy');
  return {
    release,
    abort() {
      aborted = true;
    },
    before() {
      if (aborted) throw new AssistantCapReached('calls');
      if (over()) {
        capHit = true;
        capKind ??= kind();
        throw new AssistantCapReached('tokens');
      }
      if (calls >= maxCalls) {
        capHit = true;
        capKind ??= 'calls';
        throw new AssistantCapReached('calls');
      }
      calls++;
    },
    add(n) {
      const t = Number.isFinite(n) && n > 0 ? n : 0;
      spent += t;
      billed += t;
    },
    failed() {
      spent += FAILED_CALL_TOKENS;
      failedTokens += FAILED_CALL_TOKENS;
    },
    get capHit() {
      return capHit;
    },
    get capKind() {
      return capKind;
    },
    get refusalKind() {
      return over() ? kind() : null;
    },
    answered() {
      hasAnswer = true;
    },
    get hasAnswer() {
      return hasAnswer;
    },
    get failedTokens() {
      return failedTokens;
    },
    get billedTokens() {
      return billed;
    },
    get exhausted() {
      return over();
    },
  };
}

/** The output tokens the assistant used today (UTC day), from the same `ai_usage` ledger as every AI feature. A read error counts as 0 (the per-turn cap still bounds the turn). */
// pq-allow(unused-export): asserted by the cost-ceiling unit tests
export async function assistantOutputToday(storeId: string): Promise<number> {
  try {
    return (await aiTokensToday(storeId, 'assistant')).output;
  } catch (err) {
    logger.warn({ err: (err as Error).message }, 'assistant_token_budget_read_failed');
    // An unreadable ledger is NOT "nothing used": the turn gets a small fixed allowance (the per-turn call cap still applies).
    return Math.max(0, dailyOutputCap() - LEDGER_READ_FAILED_ALLOWANCE_TOKENS);
  }
}

/**
 * Output tokens the turn was billed that the engine did not put in the ledger. The engine adds the scope classifier's tokens to its usage but does not
 * count the call, and it writes the ledger only when it counted a call: so a turn refused as off-topic (classifier only), or one that throws before the
 * engine records, would otherwise cost tokens the daily budget never sees. On an ordinary answered turn the engine's figure already holds everything: 0.
 */
export function unrecordedOutput(
  meter: Pick<TurnMeter, 'billedTokens'>,
  engine: { outputTokens: number; modelCalls: number } | undefined
): number {
  const recorded = engine && engine.modelCalls > 0 ? engine.outputTokens : 0;
  return Math.max(0, meter.billedTokens - recorded);
}

/**
 * The meter of one turn: the day's usage from the ledger PLUS what the store's other turns in flight have reserved (turn-reservation.ts), so parallel
 * turns at the edge of the cap cannot each pass it. `release()` gives this turn's reservation back (call it when the turn ends, whatever the outcome).
 */
export async function openTurnMeter(storeId: string, now: number = Date.now()): Promise<TurnMeter> {
  // In ORDER, not in parallel: reserve first, then read the ledger. A turn that finishes between the two is then counted twice at worst (its slice
  // and its recorded usage), never missed. Cost: one extra round trip of latency per turn. The ledger read is a primary read (the code uses no D1
  // read sessions or replicas), and a finishing turn records its usage BEFORE it releases its slice (assistant.routes.ts).
  const reservation = await reserveTurn(storeId, now);
  const used = await assistantOutputToday(storeId);
  return newTurnMeter(
    used,
    dailyOutputCap(),
    MAX_MODEL_CALLS_PER_TURN,
    reservation.release,
    reservation.othersTokens
  );
}

// pq-allow(unused-export): asserted by the cost-ceiling unit tests
export const CAP_TEXT = {
  ar: 'وصلت للحد اليومي من استخدام المساعد. هيرجع يشتغل بكرة، وباقي الذكاء الاصطناعي في المتجر شغال عادي.',
  en: 'You have reached the assistant daily limit. It works again tomorrow, and the rest of the store AI keeps working.',
} as const;

/** This one question needed more steps than a turn allows (the day is not used up). */
// pq-allow(unused-export): asserted by the cost-ceiling unit tests
export const STEPS_TEXT = {
  ar: 'السؤال ده محتاج خطوات كتير في مرة واحدة. جرّب تسأل عن حاجة أصغر، أو قسّمه على كذا سؤال.',
  en: 'That question needs more steps than one turn allows. Try a smaller question, or split it in two.',
} as const;

/** The store's other running questions fill what is left of the day: not the daily limit, try again shortly. */
// pq-allow(unused-export): asserted by the cost-ceiling unit tests
export const BUSY_TEXT = {
  ar: 'المساعد مشغول بأسئلة تانية دلوقتي. جرّب تاني كمان دقيقة.',
  en: 'The assistant is busy with other questions right now. Try again in a minute.',
} as const;

/** The sentence for the limit that refused the call. No plan raises the daily limit today, so there is no upgrade link. */
export function capSegments(
  locale: 'ar' | 'en',
  kind: 'tokens' | 'calls' | 'busy' = 'tokens'
): Segment[] {
  const text = kind === 'calls' ? STEPS_TEXT : kind === 'busy' ? BUSY_TEXT : CAP_TEXT;
  return [{ kind: 'text', text: text[locale] }];
}
