/**
 * PLAN-AI-1 / register row 3682 (COST-BOUNDED-1216, COST 3): a monthly Workers AI allowance per plan, a warning at 80%, a stop at
 * 100%, and a check BEFORE the model call. Ahmad 12-22: no number is set yet, so every plan is `null` = unlimited and the check
 * is a no-op until numbers are proposed from a week of meter data. The pure core is here; the usage read and the guard are in
 * `services/ai-plan-allowance.ts`.
 *
 * Units: the meter stores neurons x 1000 ("milli"). Allowances are whole neurons per Cairo month.
 */

/** Neurons per Cairo month by plan code. `null` or a missing plan = unlimited. Empty on purpose until Ahmad approves numbers. */
export const PLAN_AI_ALLOWANCE: Readonly<Record<string, number | null>> = {};

/** The share of the allowance at which the merchant is warned. */
export const WARN_AT = 0.8;

/**
 * The monthly neuron allowance of a plan: its table entry. A plan the table does not list gets the SMALLEST numeric allowance in
 * the table (fail small, never open), and `null` (unlimited) when the table has no number at all.
 */
export function monthlyNeuronAllowance(
  planCode: string,
  table: Readonly<Record<string, number | null>> = PLAN_AI_ALLOWANCE
): number | null {
  if (Object.prototype.hasOwnProperty.call(table, planCode)) return table[planCode] ?? null;
  const numbers = Object.values(table).filter((n): n is number => typeof n === 'number');
  return numbers.length > 0 ? Math.min(...numbers) : null;
}

export type AllowanceState = 'ok' | 'warn' | 'blocked';

/**
 * ok below 80%, warn from 80%, blocked from 100%. `null` allowance = unlimited = ok. A ZERO allowance is blocked: zero is never
 * green. `pct` is the whole-number percentage used (0 for unlimited).
 */
export function allowanceState(a: { usedMilli: number; allowanceNeurons: number | null }): {
  state: AllowanceState;
  pct: number;
  unlimited: boolean;
} {
  if (a.allowanceNeurons === null) return { state: 'ok', pct: 0, unlimited: true };
  if (a.allowanceNeurons <= 0) return { state: 'blocked', pct: 100, unlimited: false };
  const ratio = a.usedMilli / (a.allowanceNeurons * 1000);
  const pct = Math.floor(ratio * 100);
  const state: AllowanceState = ratio >= 1 ? 'blocked' : ratio >= WARN_AT ? 'warn' : 'ok';
  return { state, pct, unlimited: false };
}

/**
 * The limit before the call: would this call's estimated cost cross the allowance? An unknown estimate (`null`) is judged on what is
 * already used (blocked once the allowance is reached). Landing exactly on the allowance is allowed; the next call is not.
 */
export function wouldExceed(a: {
  usedMilli: number;
  allowanceNeurons: number | null;
  estimateMilli: number | null;
}): boolean {
  if (a.allowanceNeurons === null) return false;
  const limit = Math.max(0, a.allowanceNeurons) * 1000;
  if (a.estimateMilli === null) return a.usedMilli >= limit;
  return a.usedMilli + a.estimateMilli > limit;
}
