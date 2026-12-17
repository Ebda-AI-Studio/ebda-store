/**
 * COST-LIMITS-1216: the daily recipient ceiling of a newsletter BROADCAST.
 *
 * A broadcast (up to 400 recipients a call, `writeLimiter` 30/min) had no daily cap: one merchant could send 12,000 emails a minute through the
 * shared sender. The cap is the campaign table (`campaignDailyCap`: 500 / 1000 / 5000 by plan, Ruling CAMP-PLAN-2) and is ONE budget with
 * campaigns and cart-recovery mail: what those sent in the last 24 hours (`sentInLast24h`) is taken off first, then the broadcasts of today.
 *
 * Broadcasts write no recipient rows, so their share is an atomic counter in the same Redis-shaped store the search embed budget uses (the AuthState
 * Durable Object on the Worker). The shim has INCR but no INCRBY, so the counter counts blocks of {@link UNIT} recipients (one pipelined round trip,
 * at most 40 INCRs for a 400-recipient broadcast); a partial block counts as a whole one (it errs towards the cap). Fails CLOSED: with no counter there
 * is no proof of budget, and a broadcast is optional (campaigns still work).
 */
import { AppError } from '../middleware/error-handler';
import { redis } from '../services/redis.service';
import { sentInLast24h, storeCampaignDailyCap } from '../services/campaign.service';
import logger from './logger';

/** Recipients per counter unit. */
// pq-allow(unused-export): asserted by the cost-ceiling unit tests
export const BROADCAST_COUNT_UNIT = 10;
const DAY_TTL_SECONDS = 26 * 60 * 60;

// pq-allow(unused-export): asserted by the cost-ceiling unit tests
export const utcDayKey = (storeId: string, now: Date): string =>
  `newsletter:broadcast:${storeId}:${now.toISOString().slice(0, 10)}`;

// pq-allow(unused-export): asserted by the cost-ceiling unit tests
export interface BroadcastBudget {
  /** Give back the unused part when fewer recipients than reserved were reached. */
  refund(unusedRecipients: number): Promise<void>;
}

/**
 * Reserve `recipients` from today's broadcast budget BEFORE anything is sent. Throws 429 `NEWSLETTER_DAILY_CAP` when it does not fit
 * (nothing stays reserved) and 503 `NEWSLETTER_BUDGET_UNAVAILABLE` when the counter cannot be reached.
 */
export async function reserveBroadcastBudget(
  storeId: string,
  recipients: number,
  now: Date = new Date()
): Promise<BroadcastBudget> {
  const units = Math.ceil(recipients / BROADCAST_COUNT_UNIT);
  const client = redis.getClient();
  if (!client || !redis.isAvailable()) {
    logger.warn({ storeId }, '[newsletter] broadcast budget counter unavailable, not sending');
    throw new AppError(
      503,
      'NEWSLETTER_BUDGET_UNAVAILABLE',
      'The daily sending allowance could not be checked right now. Try again in a few minutes.'
    );
  }
  const [cap, others] = await Promise.all([storeCampaignDailyCap(storeId), sentInLast24h(storeId)]);
  const key = utcDayKey(storeId, now);
  const pipe = client.pipeline();
  for (let i = 0; i < units; i++) pipe.incr(key);
  pipe.expire(key, DAY_TTL_SECONDS);
  let used: number;
  try {
    const out = (await pipe.exec()) ?? [];
    const last = out[units - 1]?.[1];
    if (typeof last !== 'number') throw new Error('no counter value');
    used = last;
  } catch (err) {
    logger.warn({ err, storeId }, '[newsletter] broadcast budget check failed, not sending');
    throw new AppError(
      503,
      'NEWSLETTER_BUDGET_UNAVAILABLE',
      'The daily sending allowance could not be checked right now. Try again in a few minutes.'
    );
  }
  const refund = async (n: number): Promise<void> => {
    const back = Math.max(0, Math.min(units, Math.floor(n / BROADCAST_COUNT_UNIT)));
    if (back === 0) return;
    await Promise.all(Array.from({ length: back }, () => client.decr(key))).catch(err =>
      logger.warn({ err, storeId }, '[newsletter] budget refund failed')
    );
  };
  const broadcastToday = used * BROADCAST_COUNT_UNIT;
  const remaining = Math.max(0, cap - others - (broadcastToday - units * BROADCAST_COUNT_UNIT));
  if (others + broadcastToday > cap) {
    await refund(units * BROADCAST_COUNT_UNIT);
    throw new AppError(
      429,
      'NEWSLETTER_DAILY_CAP',
      `Your plan allows ${cap} marketing emails a day (campaigns, cart reminders and newsletters together). ${remaining} left for today; this send needs ${recipients}.`,
      { cap, remaining, requested: recipients }
    );
  }
  return { refund };
}
