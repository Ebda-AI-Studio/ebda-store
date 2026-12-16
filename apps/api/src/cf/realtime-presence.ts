/**
 * Realtime presence markers (COST-LIMITS-1216 (d)): "this room has had a socket". A write that emits to a room nobody ever joined
 * (most stores, most of the time) used to call the room's Durable Object anyway: one billed DO request per write for nothing.
 *
 * The StoreRealtime DO writes a KV marker when a user's socket authenticates (`user:<id>`) and when it subscribes to a store
 * (`store:<id>`), with a long TTL; the emitter reads it (edge-local KV, not a DO request, and inside `waitUntil`, so never on the
 * response path) and skips the DO call when there is none.
 *
 * It only ever SKIPS on a definite "no marker": no KV binding, a failed read or a failed write leaves delivery exactly as before
 * (call the DO). Residual: KV is eventually consistent (<= 60 s), so an event emitted in another data centre within a minute of the
 * very FIRST socket of a room is not delivered live; realtime is best-effort UI refresh and the page reads the data on load.
 * A marker outlives its last socket (TTL), costing only the call it used to make.
 */
import type { KVNamespaceLike } from './bindings';

const TTL_S = 7 * 24 * 3600;
const key = (room: string): string => `rt:presence:${room}`;

/** Record that `room` (`user:<id>` / `store:<id>`) has a socket. Never throws. */
export async function markPresent(kv: KVNamespaceLike | undefined, room: string): Promise<void> {
  if (!kv) return;
  try {
    await kv.put(key(room), '1', { expirationTtl: TTL_S });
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
