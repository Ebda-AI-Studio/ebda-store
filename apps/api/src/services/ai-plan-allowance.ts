/**
 * PLAN-AI-1 / register row 3682: the per-plan monthly AI allowance, wired. The pure rules are in `lib/ai/plan-allowance.ts`; this reads the
 * store's month of neurons from the meter (`ai_call_meter` + its rolled-up days, Cairo month, ONE store) and its plan, then:
 *
 *  - `aiAllowanceStatus`: ok / warn (80%) / blocked (100%) for the admin notice and the upgrade card;
 *  - `assertPlanAiAllowance`: the check BEFORE the model call; at 100% AI pauses until next month or an upgrade (Ahmad 12-22).
 *
 * While no plan has a number (`PLAN_AI_ALLOWANCE` is empty) nothing is read and nothing is refused: unlimited, as decided.
 */
import {
  regionDayStart,
  regionDayStartOffset,
  regionMonthStart,
  regionYearMonth,
} from '@ebda/shared';
import { AppError } from '../middleware/error-handler';
import { cfBindings } from '../cf/bindings';
import { cairoDay } from './ai-call-meter-rollup';
import { getEntitlements } from './plan-entitlements';
import {
  PLAN_AI_ALLOWANCE,
  allowanceState,
  monthlyNeuronAllowance,
  wouldExceed,
  type AllowanceState,
} from '../lib/ai/plan-allowance';

// pq-allow(unused-export): test seam, imported by tests/unit/ai-plan-allowance-service.test.ts
export const AI_PLAN_ALLOWANCE_CODE = 'AI_PLAN_ALLOWANCE_EXCEEDED';

const MESSAGE_EN = 'AI limit reached for this month. Upgrade your plan or wait for next month.';
const MESSAGE_AR = 'وصلت للحد الشهري للذكاء الاصطناعي. رقّي باقتك أو استنى الشهر الجاي.';

// pq-allow(unused-export): named in the return type of addons.service overview (declaration emit needs it exported)
export interface AiAllowanceStatus {
  state: AllowanceState;
  pct: number;
  unlimited: boolean;
  allowanceNeurons: number | null;
  /** Neurons used this Cairo month (known calls only: a call with unknown tokens is not in it). */
  usedNeurons: number;
}

interface Deps {
  table: Readonly<Record<string, number | null>>;
  /** The plan the store is subscribed to; null = unknown. */
  planCode: (storeId: string) => Promise<string | null>;
  /** Neurons x 1000 used by the store in the Cairo month of `now`. */
  usedMilli: (storeId: string, now: Date) => Promise<number>;
}

/** The month from the rolled-up days plus the raw rows after the last rolled day (the same stance as ai-neuron-report). */
async function monthUsedMilli(storeId: string, now: Date): Promise<number> {
  const db = (cfBindings() as { PLATFORM_DB?: object } | undefined)?.PLATFORM_DB;
  if (!db) throw new Error('platform database is not available');
  // lazy: `@ebda-src/repo` resolves only in the Worker bundle (API-NODE-LOAD-1)
  const { lastMeterDay, meterRawStoreModels, meterRolledStoreModels } =
    await import('@ebda-src/repo');
  const since = regionMonthStart(regionYearMonth(now));
  const firstDay = cairoDay(since);
  const lastDay = await lastMeterDay(db, firstDay);
  const rawFrom = lastDay
    ? regionDayStartOffset(regionDayStart(new Date(`${lastDay}T12:00:00Z`)), 1)
    : since;
  const rolled = lastDay ? await meterRolledStoreModels(db, firstDay, lastDay, 200, storeId) : [];
  const raw = await meterRawStoreModels(db, rawFrom.getTime(), now.getTime() + 1, 200, storeId);
  return [...rolled, ...raw].reduce((n, r) => n + Number(r.knownMilli ?? 0), 0);
}

const defaultDeps: Deps = {
  table: PLAN_AI_ALLOWANCE,
  planCode: async storeId => (await getEntitlements(storeId))?.subscribedPlanCode ?? null,
  usedMilli: monthUsedMilli,
};

/** ok / warn / blocked for a store this month. Unlimited (no number for its plan) reads nothing from the meter. */
export async function aiAllowanceStatus(
  storeId: string,
  now: Date = new Date(),
  deps: Deps = defaultDeps
): Promise<AiAllowanceStatus> {
  const unlimited: AiAllowanceStatus = {
    state: 'ok',
    pct: 0,
    unlimited: true,
    allowanceNeurons: null,
    usedNeurons: 0,
  };
  if (Object.values(deps.table).every(v => v === null || v === undefined)) return unlimited; // nothing to read
  const plan = await deps.planCode(storeId);
  // a plan we cannot read is NOT unlimited: it gets the table's smallest number (null only when the table has none)
  const allowanceNeurons = monthlyNeuronAllowance(plan ?? '', deps.table);
  if (allowanceNeurons === null) return unlimited;
  const usedMilli = await deps.usedMilli(storeId, now);
  const s = allowanceState({ usedMilli, allowanceNeurons });
  return {
    state: s.state,
    pct: s.pct,
    unlimited: false,
    allowanceNeurons,
    usedNeurons: Math.round(usedMilli) / 1000,
  };
}

/**
 * The limit before the model call: refuses with 402 AI_PLAN_ALLOWANCE_EXCEEDED once this call's estimate would cross the store's
 * monthly allowance (an unknown estimate: once the allowance is reached). A no-op while the table has no numbers: no read, no refusal.
 */
export async function assertPlanAiAllowance(
  storeId: string,
  opts: { estimateMilli?: number | null; now?: Date; deps?: Deps } = {}
): Promise<void> {
  const deps = opts.deps ?? defaultDeps;
  if (Object.values(deps.table).every(v => v === null || v === undefined)) return; // unlimited everywhere: nothing to read
  const now = opts.now ?? new Date();
  const plan = await deps.planCode(storeId);
  const allowanceNeurons = monthlyNeuronAllowance(plan ?? '', deps.table);
  if (allowanceNeurons === null) return;
  const usedMilli = await deps.usedMilli(storeId, now);
  if (wouldExceed({ usedMilli, allowanceNeurons, estimateMilli: opts.estimateMilli ?? null })) {
    throw new AppError(402, AI_PLAN_ALLOWANCE_CODE, MESSAGE_EN, {
      messageEn: MESSAGE_EN,
      messageAr: MESSAGE_AR,
      allowanceNeurons,
    });
  }
}
