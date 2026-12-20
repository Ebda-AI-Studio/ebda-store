/**
 * The AI pool that trial stores draw from (fake-store hardening).
 *
 * Every AI call spends the same platform day (usage-caps.ts: 1800 requests/day across the two Gemini keys), and a trial
 * store is AI-entitled. Without a partition, a handful of fake trials could spend the day and leave every paying
 * merchant without an assistant - the opposite of what the trial is for.
 *
 * So trials get their own bounded pool: `TRIAL_AI_POOL_DAILY_CAP` requests per UTC day shared by ALL trial stores, with
 * `TRIAL_AI_STORE_DAILY_CAP` per store so one trial cannot take the whole pool. Established (paid) stores keep the rest
 * of the platform day, unchanged - at the defaults that is at least 1350 of 1800 requests no matter how many trials
 * appear. Trial calls still count toward the platform cap as well, because they spend the same real quota; the pool is a
 * sub-ceiling, not extra capacity.
 *
 * The counter is a Redis INCR with a 26h expiry, the same primitive the signup controls use. Two consequences, both
 * deliberate and both cheap here:
 *   - it fails OPEN when Redis is down (a counter outage must not stop trials from using their assistant; the per-store
 *     slice and the platform cap still bound the spend);
 *   - it counts attempts, not settled calls, so a call that fails after the check still used a slot. For a cost guard
 *     that erring is the safe direction: it can only under-serve trials, never overspend.
 */
import { redis } from '../services/redis.service';
import { abuseConfig } from './abuse-config';
import logger from './logger';

export function trialAiStoreDailyCap(): number {
  return abuseConfig.trialAiStoreDailyCap();
}

export function trialAiPoolDailyCap(): number {
  return abuseConfig.trialAiPoolDailyCap();
}

/** The pool counter for the UTC day `now` falls in (UTC, the same boundary the platform caps reset on). */
function trialPoolKey(now: Date = new Date()): string {
  return `ai:trial-pool:${now.toISOString().slice(0, 10)}`;
}

interface TrialPoolSlot {
  /** False only when the pool is spent: the caller must refuse the call. */
  allowed: boolean;
  /** Requests taken from the pool today, or null when the counter could not be read. */
  used: number | null;
}

/** Check whether one more request would fit, without claiming it. An unreadable counter defers the preview. */
export async function previewTrialPoolSlot(now: Date = new Date()): Promise<TrialPoolSlot> {
  const client = redis.getClient();
  if (!client || !redis.isAvailable()) return { allowed: false, used: null };
  try {
    const raw = await client.get(trialPoolKey(now));
    const used = raw === null ? 0 : Number(raw);
    if (!Number.isSafeInteger(used) || used < 0) return { allowed: false, used: null };
    return { allowed: used < trialAiPoolDailyCap(), used };
  } catch (err) {
    logger.warn({ err }, '[ai-trial-pool] preview unavailable; deferring');
    return { allowed: false, used: null };
  }
}

/** Claim one request from the trial pool. */
export async function takeTrialPoolSlot(now: Date = new Date()): Promise<TrialPoolSlot> {
  const client = redis.getClient();
  if (!client || !redis.isAvailable()) return { allowed: true, used: null };
  const cap = trialAiPoolDailyCap();
  try {
    const key = trialPoolKey(now);
    const n = await client.incr(key);
    if (n === 1) await client.expire(key, 26 * 60 * 60);
    return { allowed: n <= cap, used: n };
  } catch (err) {
    logger.warn({ err }, '[ai-trial-pool] counter failed; allowing (fail open)');
    return { allowed: true, used: null };
  }
}
