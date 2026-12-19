import { redis } from '../services/redis.service';
import logger from '../lib/logger';

/**
 * COST-LIMITS-1216: a shared in-flight reservation for the assistant's daily token budget.
 *
 * The meter reads the day's usage once per turn, so turns of one store that start together would each see the old figure and pass the cap together.
 * Each turn therefore reserves a worst-case slice ({@link RESERVE_UNITS_PER_TURN} blocks of {@link RESERVE_UNIT_TOKENS}) in an atomic counter in the
 * Redis-shaped store (the AuthState Durable Object on the Worker), in ONE round trip, and sees the slices of the turns already in flight as spent. The
 * slice is given back in one round trip when the turn ends. Nothing is stored per model call.
 *
 * The counter is bucketed by time ({@link RESERVE_BUCKET_MS}) and every bucket expires, so a reservation nobody released (the Worker died) stops counting
 * after at most two buckets. A turn counts the current and the previous bucket. Residual: a turn longer than a bucket releases into its first bucket.
 * The shim has INCR/DECR but no INCRBY, hence blocks. A counter that cannot be reached means no reservation: the turn runs on the ledger alone
 * (an optional protection must not take the assistant down), so a store's parallel turns can then overshoot by their own slices as before.
 */
// pq-allow(unused-export): asserted by the cost-ceiling unit tests
export const RESERVE_UNIT_TOKENS = 1_000;
// pq-allow(unused-export): asserted by the cost-ceiling unit tests
export const RESERVE_UNITS_PER_TURN = 12;
// pq-allow(unused-export): asserted by the cost-ceiling unit tests
export const RESERVE_BUCKET_MS = 10 * 60_000;
const KEY_TTL_SECONDS = (2 * RESERVE_BUCKET_MS) / 1000 + 60;

const bucketKey = (storeId: string, bucket: number): string =>
  `assistant:inflight:${storeId}:${bucket}`;

// pq-allow(unused-export): asserted by the cost-ceiling unit tests
export type TurnReservation = {
  /** Tokens reserved by OTHER turns of this store that are in flight. */
  readonly othersTokens: number;
  /** Give this turn's slice back. Idempotent; never throws. */
  release(): Promise<void>;
};

const NONE: TurnReservation = { othersTokens: 0, release: async () => undefined };

/** How long reserving may take before the turn runs on the ledger alone (the shared counter is an addition, never a gate). */
// pq-allow(unused-export): asserted by the cost-ceiling unit tests
export const RESERVE_DEADLINE_MS = 800;

/**
 * Give one slice back. The pipeline reports a shard error INSIDE its results instead of throwing, so the results are read: a slice that stays
 * counted is logged, and it expires with its bucket.
 */
async function giveBack(
  client: NonNullable<ReturnType<typeof redis.getClient>>,
  key: string,
  storeId?: string
): Promise<void> {
  try {
    const back = client.pipeline();
    for (let i = 0; i < RESERVE_UNITS_PER_TURN; i++) back.decr(key);
    back.expire(key, KEY_TTL_SECONDS); // a key that already expired must not come back without a TTL
    const results = (await back.exec()) ?? [];
    const failed = results.find(r => r?.[0]);
    if (failed) throw failed[0];
  } catch (err) {
    logger.warn({ err: (err as Error).message, storeId }, 'assistant_turn_release_failed');
  }
}

export async function reserveTurn(
  storeId: string,
  now: number = Date.now()
): Promise<TurnReservation> {
  try {
    const client = redis.getClient();
    if (!client || !redis.isAvailable()) return NONE;
    const bucket = Math.floor(now / RESERVE_BUCKET_MS);
    const key = bucketKey(storeId, bucket);
    const pipe = client.pipeline();
    for (let i = 0; i < RESERVE_UNITS_PER_TURN; i++) pipe.incr(key);
    pipe.expire(key, KEY_TTL_SECONDS);
    pipe.get(bucketKey(storeId, bucket - 1));
    // A stuck shard must not hold the turn: after the deadline the turn runs on the ledger alone, and the slice that may still land is given back.
    const pending = pipe.exec();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = Symbol('expired');
    const first = await Promise.race([
      pending,
      new Promise<typeof expired>(resolve => {
        timer = setTimeout(() => resolve(expired), RESERVE_DEADLINE_MS);
      }),
    ]).finally(() => clearTimeout(timer));
    if (first === expired) {
      void pending.then(
        () => giveBack(client, key),
        () => undefined
      );
      throw new Error(`reservation did not answer in ${RESERVE_DEADLINE_MS} ms`);
    }
    const out = first ?? [];
    const after = Number(out[RESERVE_UNITS_PER_TURN - 1]?.[1]);
    const previous = Number(out[RESERVE_UNITS_PER_TURN + 1]?.[1] ?? 0);
    if (!Number.isFinite(after)) return NONE;
    const othersUnits =
      Math.max(0, after - RESERVE_UNITS_PER_TURN) +
      (Number.isFinite(previous) ? Math.max(0, previous) : 0);
    let released = false;
    return {
      othersTokens: othersUnits * RESERVE_UNIT_TOKENS,
      release: async () => {
        if (released) return;
        released = true;
        await giveBack(client, key, storeId);
      },
    };
  } catch (err) {
    logger.warn({ err: (err as Error).message, storeId }, 'assistant_turn_reserve_failed');
    return NONE;
  }
}
