import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dropEdgeGensMemo, memoisedGens } from '../../apps/api/src/lib/edge-gens-memo';
import { cachedStoreBytes, resetStorageUsageCache } from '../../apps/api/src/lib/storage-usage';

// CANCELLED-LEADER-1 on the plain reads that moved to SharedFlight: a first read that never settles (its request was cancelled)
// must not hold up the callers behind it for ever, and the sharing (one read for a burst) stays.

describe('shared reads: a dead first read does not hold the next callers', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    dropEdgeGensMemo();
    resetStorageUsageCache();
  });
  afterEach(() => vi.useRealTimers());

  it('edge generations: a burst shares one read; behind a dead read callers read again after 10 s', async () => {
    const dead = vi.fn(() => new Promise<string[] | null>(() => undefined));
    void memoisedGens(['a'], dead);
    const live = vi.fn(async () => ['1']);
    const burst = Array.from({ length: 8 }, () => memoisedGens(['a'], live));
    expect(live).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10_001);
    expect(await Promise.all(burst)).toEqual(Array(8).fill(['1']));
    expect(live).toHaveBeenCalledTimes(1);
  });

  it('edge generations: a read that a write overtook is not remembered', async () => {
    let finish!: (v: string[] | null) => void;
    const slow = vi.fn(() => new Promise<string[] | null>(r => (finish = r)));
    const first = memoisedGens(['b'], slow);
    dropEdgeGensMemo(); // a generation bump in this isolate
    finish(['old']);
    expect(await first).toEqual(['old']);
    const fresh = vi.fn(async () => ['new']);
    expect(await memoisedGens(['b'], fresh)).toEqual(['new']);
    expect(fresh).toHaveBeenCalledTimes(1);
  });

  it('storage usage: a burst shares one listing; behind a dead listing callers list again after 10 s', async () => {
    const deadList = vi.fn(
      () => new Promise<{ sizes: number[]; nextCursor: string | null }>(() => undefined)
    );
    void cachedStoreBytes('s1', deadList);
    const liveList = vi.fn(async () => ({ sizes: [10, 20], nextCursor: null }));
    const burst = Array.from({ length: 8 }, () => cachedStoreBytes('s1', liveList));
    await vi.advanceTimersByTimeAsync(10_001);
    expect(await Promise.all(burst)).toEqual(Array(8).fill(30));
    expect(liveList).toHaveBeenCalledTimes(1);
  });
});
