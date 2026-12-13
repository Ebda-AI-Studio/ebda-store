/**
 * The signup trial's own ceilings (fake-store hardening).
 *
 * A first store starts a 14-day trial on the Growth plan (onboarding.service.ts). Growth's own limits are right for a
 * merchant who pays for them and wrong for an account nobody has paid for yet:
 *   - `maxStorageMb` is null, which every reader in this codebase treats as UNLIMITED (plan-limit.service.ts
 *     assertStorageRoom), so a fake trial could fill the public bucket at our cost;
 *   - the store is AI-entitled (`ai-plan-gate.ts` allows status `trialing`) and would draw its 150/day base slice out of
 *     the one platform day (usage-caps.ts: 1800/day) that every paying merchant shares.
 *
 * These ceilings apply ONLY while the subscription status is `trialing`. The moment it is paid the plan's own limits
 * take over, and nothing here can raise a limit: each function returns the lower of the plan's number and the trial cap.
 */
import { abuseConfig } from './abuse-config';

export function trialStorageCapMb(): number {
  return abuseConfig.trialMaxStorageMb();
}

/**
 * Apply the trial storage ceiling to a plan's limits. A plan already below the cap keeps its own number (min), and a
 * null (unlimited) plan becomes the cap. Any status other than `trialing` is returned untouched.
 */
export function withTrialLimits<T extends { maxStorageMb: number | null }>(
  limits: T,
  status: string
): T {
  if (status !== 'trialing') return limits;
  const cap = trialStorageCapMb();
  const current = limits.maxStorageMb;
  return { ...limits, maxStorageMb: current === null ? cap : Math.min(current, cap) };
}
