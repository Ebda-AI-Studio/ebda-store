/**
 * express-rate-limit `Store` on the AuthState Durable Object.
 *
 * Fixed-window counters, exact and shared by every isolate (the Redis store's job on
 * Node). Used for all 24 limiters, which matters most for the auth ones (5 / 15 min
 * per IP + email): approximate, per-location counting would let a distributed guesser
 * through. A store error propagates, and every limiter sets `passOnStoreError`, so an
 * outage fails OPEN exactly as the Redis store did.
 *
 * Deliberately has no timers: a MemoryStore starts a `setInterval` at init, which
 * workerd forbids in global scope and which an isolate would not honour anyway.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Options, Store, ClientRateLimitInfo } from 'express-rate-limit';
import { AuthStateTimeoutError, applyOn, shardOf } from './auth-state-client';
import { cfWaitUntil } from './bindings';
import logger from '../lib/logger';
import type { Op } from './auth-state-core';

/**
 * PERF-RL-DO: rate-limit hits issued AHEAD of the limiters, in one batched call per shard.
 *
 * The public router's limiters are separate express-rate-limit middlewares run one after another, so each one's counter was
 * its own serial Durable Object round trip (3-4 per public request, measured 2026-11-09). `prefetchHits` sends every hit a
 * request is about to make at once (the public family co-locates on the client's shard, auth-state-client `shardKey`); a
 * limiter's `increment` then takes its prefetched result instead of calling out. The limiters themselves are unchanged:
 * same keys, limits, windows, headers, 429 bodies, skips and decrements.
 *
 * A prediction can only cost time, never a count: a limiter that finds no prefetched hit calls the DO itself as before, and a
 * prefetched hit no limiter took (a skipped limiter, an earlier 429) is taken back with `unhit` when the response ends
 * ({@link releaseUnconsumed}). A failed prefetch falls back to the direct call.
 *
 * LAUNCH-RL-MISS: a `peek` rides the same batch but only READS a counter (`get` + `pttl`, existing ops), for a limiter that
 * counts after the response (the store-miss limiter, middleware/security.ts). It is never a hit: `increment` does not take
 * it and nothing is taken back for it.
 */
interface Prefetched {
  windowMs: number;
  /** [count, resetAtMs]; for a peek resetAtMs is 0 when no window is open. */
  result: Promise<[number, number]>;
  consumed: boolean;
  landed: boolean;
  peek?: true;
  /**
   * PERF-BATCH-1: the batched call this entry rode carries at least one fail-CLOSED key (Ruling API-HANG-2), so a timeout of
   * that call fails every member closed, a public read key included: the strictest class among the members of one call wins.
   */
  batchFailsClosed: boolean;
}
export type PrefetchedHits = Map<string, Prefetched>;
const prefetched = new AsyncLocalStorage<PrefetchedHits>();

export function prefetchHits(
  entries: Array<{ key: string; windowMs: number }>,
  peeks: string[] = [],
  into: PrefetchedHits = new Map()
): PrefetchedHits {
  // PERF-BATCH-1: `into` is the request's map when an earlier batch already prefetched some keys; those are not sent again.
  const map = into;
  const byShard = new Map<
    number,
    { hits: Array<{ key: string; windowMs: number }>; reads: string[] }
  >();
  const seen = new Set<string>(map.keys());
  const slot = (key: string) => {
    let s = byShard.get(shardOf(key));
    if (!s) byShard.set(shardOf(key), (s = { hits: [], reads: [] }));
    return s;
  };
  for (const e of entries) {
    if (seen.has(e.key)) continue;
    seen.add(e.key);
    slot(e.key).hits.push(e);
  }
  for (const key of peeks) {
    if (seen.has(key)) continue;
    seen.add(key);
    slot(key).reads.push(key);
  }
  for (const { hits: list, reads } of byShard.values()) {
    // a key with its OWN degraded-mode allowance (search, cart, checkout) does not make its batch strict: the plain public reads beside it stay fail-open
    const batchFailsClosed = [...list.map(e => e.key), ...reads].some(
      k => !failsOpen(k) && !isCostBearing(k)
    );
    // hits first: the reads follow them in the same call
    const call = applyOn(
      list[0]?.key ?? reads[0],
      [
        ...list.map(e => ['hit', e.key, e.windowMs] as Op),
        ...reads.flatMap(k => [['get', k] as Op, ['pttl', k] as Op]),
      ],
      { bounded: true }
    );
    reads.forEach((key, j) => {
      const at = list.length + 2 * j;
      const entry: Prefetched = {
        windowMs: 0,
        consumed: true,
        landed: false,
        peek: true,
        batchFailsClosed,
        result: call.then(out => {
          const count = Number(out[at] ?? 0);
          const ttl = Number(out[at + 1]);
          return [Number.isFinite(count) ? count : 0, ttl > 0 ? Date.now() + ttl : 0];
        }),
      };
      entry.result.catch(() => undefined);
      map.set(key, entry);
    });
    list.forEach((e, j) => {
      const entry: Prefetched = {
        windowMs: e.windowMs,
        consumed: false,
        landed: false,
        batchFailsClosed,
        result: call.then(out => {
          entry.landed = true;
          return out[j] as [number, number];
        }),
      };
      entry.result.catch(() => undefined);
      map.set(e.key, entry);
    });
  }
  return map;
}

export function runWithPrefetchedHits<T>(hits: PrefetchedHits, fn: () => T): T {
  return prefetched.run(hits, fn);
}

/** The prefetched hits of the running request, if a batch was sent for it (PERF-BATCH-1: a later batch adds to it). */
export function currentPrefetchedHits(): PrefetchedHits | undefined {
  return prefetched.getStore();
}

/** Take back every prefetched hit no limiter consumed (once it has landed). One call per shard; never throws. */
export async function releaseUnconsumed(hits: PrefetchedHits): Promise<unknown> {
  const left = [...hits].filter(([, e]) => !e.consumed);
  for (const [, e] of left) e.consumed = true;
  await Promise.allSettled(left.map(([, e]) => e.result));
  const byShard = new Map<number, string[]>();
  for (const [key, e] of left) {
    if (!e.landed) continue;
    const list = byShard.get(shardOf(key)) ?? [];
    list.push(key);
    byShard.set(shardOf(key), list);
  }
  return Promise.all(
    [...byShard.values()].map(keys =>
      applyOn(
        keys[0],
        keys.map(k => ['unhit', k] as Op)
      ).catch(() => undefined)
    )
  );
}

/**
 * API-HANG-2: the limiters that may fail OPEN when AuthState times out: anonymous public READS only (a storefront that cannot
 * count a browse should still serve it). Keyed by the store prefix `rl:<name>:` (middleware/security.ts makeRateLimitStore).
 * Anything not listed, including a limiter added later, fails CLOSED. tests/unit/api-hang-limiter-fail-mode.test.ts pins the list.
 */
export const RL_FAIL_OPEN_PREFIXES: readonly string[] = [
  'rl:public:',
  'rl:public-tenant:',
  'rl:store-resolve:',
  'rl:store-miss:',
  'rl:view-ingest:',
];
export const FAIL_CLOSED_HITS = Number.MAX_SAFE_INTEGER;
export function failsOpen(redisKey: string): boolean {
  return RL_FAIL_OPEN_PREFIXES.some(p => redisKey.startsWith(p));
}

/**
 * COST-LIMITS-1216: the COST-BEARING limiters, the ones whose requests spend money (a search query is an embedding call plus a scan, a cart or an
 * order write is StoreDO + D1 work): storefront search, cart operations and the checkout write limiter (`POST /orders`; the merchant admin writes keep the plain `rl:write:` limiter and its old behaviour). They used to
 * fail OPEN on a Durable Object error (search on a timeout, all three on any other error), so an overloaded AuthState removed the very limit that
 * keeps a flood from running up the bill. They now fail CLOSED with a SMALL PER-INSTANCE ALLOWANCE: while the counter cannot be read, each isolate
 * lets {@link LOCAL_ALLOWANCE} requests per window per key through (a DO blip does not take checkout down) and answers the limiter's normal 429
 * past it. Plain public reads (`rl:public:` and friends above) stay fail-open.
 */
// pq-allow(unused-export): asserted by the cost-ceiling unit tests
export const RL_COST_BEARING_PREFIXES: readonly string[] = [
  'rl:public-search:',
  'rl:cart:',
  'rl:checkout-write:',
];
// pq-allow(unused-export): asserted by the cost-ceiling unit tests
export const LOCAL_ALLOWANCE = 10;
/**
 * The allowance is keyed on the limiter prefix and the client address, NOT on the limiter's own key: the cart key can be a header the caller
 * chooses, so keying on it would hand out a fresh allowance per value. Per address per isolate per window: 30, the same figure as the cart
 * limiter's normal ceiling, because shoppers behind one mobile-carrier address share it (a single phone stays far below it). With no address
 * in scope the prefix has ONE shared bucket of {@link LOCAL_ALLOWANCE}.
 */
// pq-allow(unused-export): asserted by the cost-ceiling unit tests
export const LOCAL_ALLOWANCE_PER_IP = 30;
/** One bounded map per prefix; a full map drops only expired entries, then refuses unseen keys (it is never cleared). */
// pq-allow(unused-export): asserted by the cost-ceiling unit tests
export const LOCAL_ALLOWANCE_MAX_KEYS_PER_PREFIX = 500;
const NO_ADDRESS = 'noaddr';
type AllowanceEntry = { windowStart: number; count: number };
const localAllowance = new Map<string, Map<string, AllowanceEntry>>();
const clientAddress = new AsyncLocalStorage<string>();
/** Run `fn` with the request's client address in scope, for the degraded allowance below. */
export function runWithClientIp<T>(ip: string, fn: () => T): T {
  return clientAddress.run(ip, fn);
}
// pq-allow(unused-export): asserted by the cost-ceiling unit tests
export function isCostBearing(redisKey: string): boolean {
  return RL_COST_BEARING_PREFIXES.some(p => redisKey.startsWith(p));
}
/** Count one request against this isolate's allowance for the prefix + client address; true while it is still inside it. */
// pq-allow(unused-export): asserted by tests/unit/cost-limiter-fail-closed.test.ts
export function takeLocalAllowance(redisKey: string, windowMs: number, now = Date.now()): boolean {
  const prefix = RL_COST_BEARING_PREFIXES.find(p => redisKey.startsWith(p)) ?? redisKey;
  const address = clientAddress.getStore();
  const who = address ?? NO_ADDRESS;
  let bucket = localAllowance.get(prefix);
  if (!bucket) localAllowance.set(prefix, (bucket = new Map()));
  const e = bucket.get(who);
  if (e && now - e.windowStart < windowMs) {
    e.count += 1;
    return e.count <= (address ? LOCAL_ALLOWANCE_PER_IP : LOCAL_ALLOWANCE);
  }
  if (!e && bucket.size >= LOCAL_ALLOWANCE_MAX_KEYS_PER_PREFIX) {
    for (const [k, v] of bucket) if (now - v.windowStart >= windowMs) bucket.delete(k);
    // still full of live entries: an unseen address is refused, nothing already counted is forgotten
    if (bucket.size >= LOCAL_ALLOWANCE_MAX_KEYS_PER_PREFIX) return false;
  }
  bucket.set(who, { windowStart: now, count: 1 });
  return true;
}
// pq-allow(unused-export): test reset
export const resetLocalAllowance = (): void => localAllowance.clear();

export class CfRateLimitStore implements Store {
  readonly localKeys = false;
  private windowMs = 60_000;

  constructor(readonly prefix: string) {}

  init(options: Options): void {
    this.windowMs = options.windowMs;
  }

  private k(key: string): string {
    return `${this.prefix}${key}`;
  }

  /**
   * AuthState did not answer within AUTH_STATE_TIMEOUT_MS (Ruling API-HANG-2). A public read limiter fails OPEN: the error goes to
   * express-rate-limit, whose `passOnStoreError` serves the request, as on any AuthState outage. Every other limiter (sign-in,
   * OTP, reset, refresh, signup, passkey, writes, payments, coupons, uploads, the global one) fails CLOSED: the store answers
   * "over the limit", so the limiter's own handler sends its normal 429 body with `Retry-After` for the rest of the window.
   */
  private onTimeout(
    redisKey: string,
    err: AuthStateTimeoutError,
    batchFailsClosed = false
  ): ClientRateLimitInfo {
    if (isCostBearing(redisKey)) return this.onCostBearingError(redisKey, err);
    if (failsOpen(redisKey) && !batchFailsClosed) throw err;
    return { totalHits: FAIL_CLOSED_HITS, resetTime: new Date(Date.now() + this.windowMs) };
  }

  /** A cost-bearing limiter cannot read its counter (any Durable Object error): the per-instance allowance, then the limiter's own 429. */
  private onCostBearingError(redisKey: string, err: unknown): ClientRateLimitInfo {
    const inside = takeLocalAllowance(redisKey, this.windowMs);
    logger.warn(
      {
        event: 'rate_limit_store_error',
        prefix: this.prefix,
        allowed: inside,
        kind: (err as Error)?.name,
      },
      'cost-bearing limiter could not read its counter'
    );
    return {
      totalHits: inside ? 1 : FAIL_CLOSED_HITS,
      resetTime: new Date(Date.now() + this.windowMs),
    };
  }

  async get(key: string): Promise<ClientRateLimitInfo | undefined> {
    const redisKey = this.k(key);
    // (named `read`, not `pre`: the defence-mutation record finds the hit lookup in `increment` by its exact text)
    const read = prefetched.getStore()?.get(redisKey);
    if (read?.peek) {
      try {
        const [hits, resetAt] = await read.result;
        if (hits <= 0) return undefined;
        return { totalHits: hits, resetTime: new Date(resetAt || Date.now() + this.windowMs) };
      } catch (err) {
        if (err instanceof AuthStateTimeoutError)
          return this.onTimeout(redisKey, err, read.batchFailsClosed);
        // the batched call failed: read directly below (a store error there fails open at the caller)
      }
    }
    try {
      const [value, pttl] = (await applyOn(
        redisKey,
        [
          ['get', redisKey],
          ['pttl', redisKey],
        ],
        { bounded: true }
      )) as [string | null, number];
      if (value === null) return undefined;
      return { totalHits: Number(value), resetTime: new Date(Date.now() + Math.max(0, pttl)) };
    } catch (err) {
      if (err instanceof AuthStateTimeoutError) return this.onTimeout(redisKey, err);
      if (isCostBearing(redisKey)) return this.onCostBearingError(redisKey, err);
      throw err;
    }
  }

  async increment(key: string): Promise<ClientRateLimitInfo> {
    const redisKey = this.k(key);
    const pre = prefetched.getStore()?.get(redisKey);
    if (pre && !pre.consumed && pre.windowMs === this.windowMs) {
      pre.consumed = true;
      try {
        const [hits, resetAt] = await pre.result;
        return { totalHits: hits, resetTime: new Date(resetAt) };
      } catch (err) {
        if (err instanceof AuthStateTimeoutError)
          return this.onTimeout(redisKey, err, pre.batchFailsClosed);
        // the batched call failed: count directly below (a store error there fails open as before)
      }
    }
    try {
      const [res] = (await applyOn(redisKey, [['hit', redisKey, this.windowMs]], {
        bounded: true,
      })) as [[number, number]];
      return { totalHits: res[0], resetTime: new Date(res[1]) };
    } catch (err) {
      if (err instanceof AuthStateTimeoutError) return this.onTimeout(redisKey, err);
      if (isCostBearing(redisKey)) return this.onCostBearingError(redisKey, err);
      throw err;
    }
  }

  /**
   * The give-back of a failures-only limiter (`skipSuccessfulRequests`: the IP-wide sign-in limiter, passkey finish).
   * express-rate-limit counts every request up front and calls this AFTER the response has finished, without waiting for it.
   * On a Worker that is work past the response: unless it is handed to `waitUntil` the runtime may drop the call when the
   * request ends, and a SUCCESSFUL request stays counted as a failure (production 2026-11-09: seven sequential 200s moved
   * a failures-only budget from 19 to 14). Never throws: nothing awaits it, and a lost give-back cannot be retried.
   */
  async decrement(key: string): Promise<void> {
    const redisKey = this.k(key);
    const done = applyOn(redisKey, [['unhit', redisKey]], { bounded: true }).catch(() => undefined);
    cfWaitUntil(done);
    await done;
  }

  async resetKey(key: string): Promise<void> {
    const redisKey = this.k(key);
    await applyOn(redisKey, [['del', redisKey]]);
  }
}
