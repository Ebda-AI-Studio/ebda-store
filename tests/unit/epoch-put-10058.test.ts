// Sentry EBDA-WEB-2: R2 refuses concurrent writes of one object (10058). A purge burst must coalesce, retry, and never
// leave an epoch older than the purge (Ruling STORE-EDGE-1).
import { describe, it, expect, vi } from 'vitest';
import { EPOCH_PUT_BACKOFF_MS, bumpEpochs, type R2Like } from '../../apps/web/store-edge-cache';

const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const KEY = `html-epoch/id/${ID}`;
const R2_10058 = () =>
  new Error('put: Reduce your concurrent request rate for the same object. (10058)');
const noSleep = async () => {};

/** Like R2: a put while another put of the same key is in flight fails with 10058. Optional scripted failures. */
class FakeR2 implements R2Like {
  store = new Map<string, string>();
  puts: Array<{ key: string; value: string }> = [];
  inflight = new Set<string>();
  failNext: Error[] = [];
  async get(k: string) {
    const v = this.store.get(k);
    return v === undefined ? null : { text: async () => v };
  }
  async put(key: string, value: string) {
    this.puts.push({ key, value });
    if (this.inflight.has(key)) throw R2_10058();
    this.inflight.add(key);
    try {
      await new Promise(r => setTimeout(r, 5));
      const e = this.failNext.shift();
      if (e) throw e;
      this.store.set(key, value);
    } finally {
      this.inflight.delete(key);
    }
  }
}

describe('purge epoch writes under R2 10058', () => {
  it('a burst of bumps for one store makes few puts, none rejected, and stores the newest time', async () => {
    const r2 = new FakeR2();
    await Promise.all(
      [1000, 1003, 1001, 1005, 1002, 1004].map(t => bumpEpochs(r2, [`products:${ID}`], t, noSleep))
    );
    expect(r2.puts.length).toBeLessThanOrEqual(2);
    expect(r2.store.get(KEY)).toBe('1005');
  });

  it('a 10058 then success retries and lands the epoch', async () => {
    const r2 = new FakeR2();
    r2.failNext = [R2_10058()];
    const waits: number[] = [];
    await bumpEpochs(r2, [`products:${ID}`], 2000, async ms => void waits.push(ms));
    expect(r2.store.get(KEY)).toBe('2000');
    expect(waits.length).toBe(1);
  });

  it('a newer purge arriving during a retry is what ends up stored (never backwards)', async () => {
    const r2 = new FakeR2();
    r2.failNext = [R2_10058()];
    let second: Promise<void> | undefined;
    await bumpEpochs(r2, [`products:${ID}`], 3000, async () => {
      second = bumpEpochs(r2, [`products:${ID}`], 3500, noSleep);
    });
    await second;
    expect(r2.store.get(KEY)).toBe('3500');
    // an OLDER stamp arriving while one is in flight cannot lower it
    const r3 = new FakeR2();
    await Promise.all([
      bumpEpochs(r3, [`products:${ID}`], 4000, noSleep),
      bumpEpochs(r3, [`products:${ID}`], 3900, noSleep),
    ]);
    expect(r3.store.get(KEY)).toBe('4000');
  });

  it('a persistent 10058 gives up inside the bound, rejects, and the sleeps total under 1 s', async () => {
    const r2 = new FakeR2();
    r2.failNext = Array.from({ length: 10 }, R2_10058);
    const waits: number[] = [];
    await expect(
      bumpEpochs(r2, [`products:${ID}`], 5000, async ms => void waits.push(ms))
    ).rejects.toThrow(/10058/);
    expect(r2.puts.length).toBe(EPOCH_PUT_BACKOFF_MS.length + 1);
    expect(waits.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(1000);
    r2.failNext = []; // the failed key is not stuck: the next purge writes normally
    await bumpEpochs(r2, [`products:${ID}`], 5100, noSleep);
    expect(r2.store.get(KEY)).toBe('5100');
  });

  it('every caller waiting on a failed write is told it failed', async () => {
    const r2 = new FakeR2();
    r2.failNext = [new Error('boom')];
    const out = await Promise.allSettled([
      bumpEpochs(r2, [`products:${ID}`], 6000, noSleep),
      bumpEpochs(r2, [`products:${ID}`], 6001, noSleep),
    ]);
    expect(out.map(o => o.status)).toEqual(['rejected', 'rejected']);
  });

  it('another R2 error is not retried', async () => {
    const r2 = new FakeR2();
    r2.failNext = [new Error('R2 internal error (10001)')];
    const waits: number[] = [];
    await expect(
      bumpEpochs(r2, [`products:${ID}`], 7000, async ms => void waits.push(ms))
    ).rejects.toThrow(/10001/);
    expect(r2.puts.length).toBe(1);
    expect(waits).toEqual([]);
  });

  it('different keys do not share a write', async () => {
    const r2 = new FakeR2();
    await bumpEpochs(r2, [`products:${ID}`, 'store-slug:shop-a'], 8000, noSleep);
    expect(r2.store.get(KEY)).toBe('8000');
    expect(r2.store.get('html-epoch/host/shop-a.ebda.app')).toBe('8000');
  });

  // Production builds a fresh R2 wrapper per request: coalescing must not depend on the handle.
  const fresh = (r2: FakeR2): R2Like => ({
    get: k => r2.get(k),
    put: (k, v) => r2.put(k, v),
  });

  it('coalesces across a NEW handle per call, as production does', async () => {
    const r2 = new FakeR2();
    await Promise.all(
      [1000, 1003, 1001, 1005, 1002, 1004].map(t =>
        bumpEpochs(fresh(r2), [`products:${ID}`], t, noSleep)
      )
    );
    expect(r2.puts.length).toBeLessThanOrEqual(2);
    expect(r2.store.get(KEY)).toBe('1005');
  });

  it('a retried older write never lands after a newer one (new handle per call)', async () => {
    const r2 = new FakeR2();
    r2.failNext = [R2_10058()];
    let second: Promise<void> | undefined;
    await bumpEpochs(fresh(r2), [`products:${ID}`], 3000, async () => {
      second = bumpEpochs(fresh(r2), [`products:${ID}`], 3500, noSleep);
    });
    await second;
    expect(r2.store.get(KEY)).toBe('3500');
    const sent = r2.puts.map(p => Number(p.value));
    expect(sent).toEqual([...sent].sort((a, b) => a - b)); // never a smaller value after a larger one
    expect(sent.at(-1)).toBe(3500);
  });

  it('registers the shared write with waitUntil, once per burst', async () => {
    const r2 = new FakeR2();
    const registered: Promise<unknown>[] = [];
    const wu = (p: Promise<unknown>) => void registered.push(p);
    await Promise.all(
      [1, 2, 3].map(t => bumpEpochs(fresh(r2), [`products:${ID}`], 100 + t, noSleep, 1000, wu))
    );
    expect(registered.length).toBe(1);
    expect(r2.store.get(KEY)).toBe('103');
  });

  it('an entry left behind by a cancelled request is taken over after the stale age, never stuck', async () => {
    const hangOnce = (r2: FakeR2): R2Like => {
      let first = true;
      return {
        get: k => r2.get(k),
        put: (k, v) => (first ? ((first = false), new Promise<void>(() => {})) : r2.put(k, v)),
      };
    };
    const r2 = new FakeR2();
    const t0 = Date.now();
    // the first write never settles (its request was cancelled by the runtime); its caller gives up at the cap
    await expect(bumpEpochs(hangOnce(r2), [`products:${ID}`], 7000, noSleep, 20)).rejects.toThrow(
      /pending/
    );
    // inside the stale age the entry is still shared (joins it, waits, fails at its own cap)
    await expect(bumpEpochs(fresh(r2), [`products:${ID}`], 7100, noSleep, 20)).rejects.toThrow(
      /pending/
    );
    // after the stale age a fresh write starts and lands the newest value
    const spy = vi.spyOn(Date, 'now').mockReturnValue(t0 + 6000);
    try {
      await bumpEpochs(fresh(r2), [`products:${ID}`], 7200, noSleep, 500);
    } finally {
      spy.mockRestore();
    }
    expect(r2.store.get(KEY)).toBe('7200');
    // and the key is clear again for normal use
    await bumpEpochs(fresh(r2), [`products:${ID}`], 7300, noSleep);
    expect(r2.store.get(KEY)).toBe('7300');
  });

  it('one caller waits at most the cap, then fails so the durable retry takes over', async () => {
    const r2 = new FakeR2();
    r2.failNext = [R2_10058()];
    const slow = () => new Promise<void>(r => setTimeout(r, 300));
    const t0 = Date.now();
    await expect(bumpEpochs(fresh(r2), [`products:${ID}`], 9000, slow, 50)).rejects.toThrow(
      /pending/
    );
    expect(Date.now() - t0).toBeLessThan(250);
    await new Promise(r => setTimeout(r, 400)); // the write itself still finishes, with the newest value
    expect(r2.store.get(KEY)).toBe('9000');
  });
});
