/**
 * COST-LIMITS-1216: today's newsletter-broadcast counter, shared by the two sides of the ONE daily marketing-mail budget.
 * A broadcast reserves recipients in it (lib/newsletter-daily-budget.ts) and campaigns read it (services/campaign.service.ts `sentTowardDailyCap`),
 * so broadcasts count against the campaign cap and campaigns against the broadcast cap.
 *
 * Broadcasts write no recipient rows, so their share is an atomic counter in the Redis-shaped store (the AuthState Durable Object on the Worker).
 * The shim has INCR but no INCRBY, so it counts blocks of {@link BROADCAST_COUNT_UNIT} recipients; a partial block counts as a whole one.
 * The counter is per UTC day while the campaign side is a rolling 24 hours: a broadcast sent late in the evening stops counting at 00:00 UTC.
 */
import { redis } from '../services/redis.service';

/** Recipients per counter unit. */
export const BROADCAST_COUNT_UNIT = 10;
export const BROADCAST_DAY_TTL_SECONDS = 26 * 60 * 60;

export const utcDayKey = (storeId: string, now: Date): string =>
  `newsletter:broadcast:${storeId}:${now.toISOString().slice(0, 10)}`;

/** Recipients of broadcasts today (UTC). A counter that cannot be read counts as 0: a campaign is never blocked by it (the broadcast side fails closed instead). */
export async function broadcastSentToday(storeId: string, now: Date = new Date()): Promise<number> {
  try {
    const client = redis.getClient();
    if (!client || !redis.isAvailable()) return 0;
    const v = Number(await client.get(utcDayKey(storeId, now)));
    return Number.isFinite(v) && v > 0 ? v * BROADCAST_COUNT_UNIT : 0;
  } catch {
    return 0;
  }
}
