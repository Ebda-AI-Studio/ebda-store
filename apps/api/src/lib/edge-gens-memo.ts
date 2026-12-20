/**
 * Per-isolate memo of the cache generations an edge-cache HIT is validated against (Ruling NZ-D3, NEON-SCALE-1 rule 4).
 *
 * Without it every anonymous storefront hit reads the generation Durable Object(s); with it one isolate reads a given set of
 * names at most once per 2 s, however many hits it serves. Applies ONLY to validating a stored copy. A fill still takes its
 * snapshot fresh (`captureEdgeSnapshot`) and the fill-race guard in public-cache reads fresh, so the memo can only make a hit
 * look valid for longer, never make a stale fill look fresh.
 *
 * STALENESS CLASS: BOUNDED, residual <= 2 s per data-centre isolate (a price / stock figure on a read-only listing; checkout,
 * cart and order read price and stock authoritatively from the StoreDO). A write in THIS isolate drops the memo at once
 * (`dropEdgeGensMemo`, called by every generation bump), so the isolate that took the write never serves its own stale copy.
 * Cost if wrong: a shopper sees an old listing price for <= 2 s; the charged price is always current.
 */
import { SharedFlight } from './shared-flight';

export const EDGE_GENS_MEMO_MS = 2000;
/**
 * The store STATUS generation (`public:store:resolve:<host>`) was read fresh on every hit (Ruling NZ-D1: a suspended or re-pointed
 * store must stop being served at once). Ruling COST-STATUS-MEMO-1 (docs/rulings; a controller ruling, COST-LIMITS-1216 plan
 * proposes the memo) memoises it for 1 s per isolate: BOUNDED, residual <= the larger of 1 s and one read's round trip (2.5 s deadline; a hit joins a read in flight) (a
 * write in THIS isolate still drops it at once via `dropEdgeGensMemo`). Cost if wrong: a just-suspended store is still served
 * from the edge cache by another data-centre isolate for up to 1 s; checkout and every authenticated call read the store live.
 */
export const EDGE_STATUS_GEN_MEMO_MS = 1000;
const MAX_ENTRIES = 5000;

/**
 * A value is remembered for 2 s from the moment its read began. The read itself is a SharedFlight (CANCELLED-LEADER-1): callers
 * share one read, it outlives a disconnecting first request, and nobody joins one that is dead. An unverifiable answer (null),
 * a throw, and a read that a write overtook (`dropEdgeGensMemo` bumps `epoch`) are never remembered.
 */
const memo = new Map<string, { at: number; value: string[] }>();
const flight = new SharedFlight<string[] | null>();
let epoch = 0;

export function dropEdgeGensMemo(): void {
  epoch++;
  memo.clear();
  flight.clear();
}

export function memoisedGens(
  names: string[],
  read: (names: string[]) => Promise<string[] | null>,
  now: number = Date.now(),
  ttlMs: number = EDGE_GENS_MEMO_MS
): Promise<string[] | null> {
  const key = names.join('\u0000');
  const hit = memo.get(key);
  if (hit && now - hit.at < ttlMs) return Promise.resolve(hit.value);
  if (memo.size >= MAX_ENTRIES) memo.clear();
  const startedIn = epoch;
  return flight.run(key, async () => {
    const value = await read(names);
    if (value !== null && startedIn === epoch) memo.set(key, { at: now, value });
    return value;
  });
}
