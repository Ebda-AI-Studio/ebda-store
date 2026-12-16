/**
 * Realtime presence markers (COST-LIMITS-1216 (d)): "this room has had a socket". A write that emits to a room nobody ever joined
 * (most stores, most of the time) used to call the room's Durable Object anyway: one billed DO request per write for nothing.
 *
 * The StoreRealtime DO writes a KV marker when a user's socket authenticates (`user:<id>`) and when it subscribes to a store
 * (`store:<id>`); the emitter reads it (edge-local KV, not a DO request, and inside `waitUntil`, so never on the response path)
 * and skips the DO call when there is none.
 *
 * KV WRITES are billed (about 10x a read), so a connect does NOT write every time: the marker holds the time it was written and is
 * only rewritten when it is missing or older than {@link REFRESH_MS} (a read is the cost of every connect, a write at most one per
 * room per day). The TTL is 7 days, so a room that keeps connecting never loses its marker.
 *
 * It only ever SKIPS on a definite "no marker": no KV binding, a failed read or a failed write leaves delivery exactly as before
 * (call the DO). Residual: KV is eventually consistent (<= 60 s), so an event emitted in another data centre within a minute of the
 * very FIRST socket of a room is not delivered live; realtime is best-effort UI refresh and the page reads the data on load.
 * A marker outlives its last socket (TTL), costing only the call it used to make.
 */
import type { KVNamespaceLike } from './bindings';

const TTL_S = 7 * 24 * 3600;
/** A marker younger than this is not rewritten. */
export const PRESENCE_REFRESH_MS = 24 * 3600 * 1000;
const key = (room: string): string => `rt:presence:${room}`;

/** Record that `room` (`user:<id>` / `store:<id>`) has a socket; one write per room per day at most. Never throws. */
export async function markPresent(
  kv: KVNamespaceLike | undefined,
  room: string,
  now: number = Date.now()
): Promise<void> {
  if (!kv) return;
  try {
    const at = Number(await kv.get(key(room)));
    if (Number.isFinite(at) && at > 0 && now - at < PRESENCE_REFRESH_MS) return;
    await kv.put(key(room), String(now), { expirationTtl: TTL_S });
  } catch {
    /* a missing marker only costs a skipped emit, so the failure is not worth failing a socket for */
  }
}

/** False ONLY when KV answered and holds no marker for `room`; every doubt (no binding, a failed read) is "present". */
export async function hasPresence(kv: KVNamespaceLike | undefined, room: string): Promise<boolean> {
  if (!kv) return true;
  try {
    return (await kv.get(key(room))) !== null;
  } catch {
    return true;
  }
}
