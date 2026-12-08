import { cfWaitUntil } from '../cf/bindings';

/**
 * Cross-request single-flight for a PURE READ (CANCELLED-LEADER-1).
 *
 * N concurrent callers of one key share ONE `load()`, so the database load does not grow. The plain `Map<key, Promise>` this
 * replaces had one flaw on Workers: when the shopper that started the read (the leader) disconnected, or was answered while the
 * read was still open, workerd cancelled that request and its pending promise never settled. The `finally` that removed the
 * entry belonged to the same dead request, so the entry stayed until the isolate died and EVERY later caller of the key waited
 * on it forever (measured on workerd: requests 2 and 3 to a product page and to the store layout hung).
 *
 * Two halves, each covered by its own test:
 *  1. the leader's read is handed to `cfWaitUntil`, so a disconnect or an early answer no longer cancels it, and the entry is
 *     cleared by the read's own settle handler (not by the caller's `finally`);
 *  2. a follower never joins an entry older than `maxAgeMs`, and never waits past it: a read that is dead anyway (outlived
 *     waitUntil's grace) is replaced and loaded again.
 *
 * ONLY for reads. A call that may have reached a gateway or carrier (create payment, refund, shipment) must never be re-run
 * after a stuck first attempt, so those do not use this class.
 */
export const SHARED_FLIGHT_MAX_AGE_MS = 10_000;

interface Entry<T> {
  promise: Promise<T>;
  startedAt: number;
  /** The one re-read that took over from this entry when it went past the limit; every follower of the entry shares it. */
  replacement?: Promise<T>;
}

const TIMED_OUT = Symbol('shared-flight-timed-out');

export class SharedFlight<T> {
  private readonly entries = new Map<string, Entry<T>>();

  constructor(
    private readonly maxAgeMs: number = SHARED_FLIGHT_MAX_AGE_MS,
    private readonly now: () => number = Date.now
  ) {}

  /** The read a caller of `key` would join right now, or undefined (no entry, or one too old to trust). */
  peek(key: string): Promise<T> | undefined {
    const e = this.entries.get(key);
    return e && this.now() - e.startedAt < this.maxAgeMs ? e.promise : undefined;
  }

  run(key: string, load: () => Promise<T>): Promise<T> {
    const existing = this.entries.get(key);
    if (existing && this.now() - existing.startedAt < this.maxAgeMs) {
      return this.follow(key, existing, load);
    }
    return this.lead(key, load);
  }

  private lead(key: string, load: () => Promise<T>): Promise<T> {
    const promise = (async () => load())();
    const entry: Entry<T> = { promise, startedAt: this.now() };
    this.entries.set(key, entry);
    const clear = (): void => {
      if (this.entries.get(key) === entry) this.entries.delete(key);
    };
    promise.then(clear, clear);
    // keep the read alive when the request that started it ends first (disconnect, or an answer sent before the read is done)
    cfWaitUntil(promise);
    return promise;
  }

  private async follow(key: string, entry: Entry<T>, load: () => Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const patience = new Promise<typeof TIMED_OUT>(resolve => {
      timer = setTimeout(
        () => resolve(TIMED_OUT),
        Math.max(0, this.maxAgeMs - (this.now() - entry.startedAt))
      );
    });
    try {
      const result = await Promise.race([entry.promise, patience]);
      if (result !== TIMED_OUT) return result;
    } finally {
      clearTimeout(timer);
    }
    // the leader outlived its limit: drop its entry and read again (as the new shared leader, or behind one a sibling started)
    if (entry.replacement) return entry.replacement;
    if (this.entries.get(key) === entry) this.entries.delete(key);
    const next = this.run(key, load);
    entry.replacement = next;
    return next;
  }

  delete(key: string): void {
    this.entries.delete(key);
  }

  deletePrefix(prefix: string): void {
    for (const key of [...this.entries.keys()])
      if (key.startsWith(prefix)) this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }

  get size(): number {
    return this.entries.size;
  }
}
