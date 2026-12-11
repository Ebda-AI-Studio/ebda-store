import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runWithWaitUntil } from '../../cf/bindings';
import { SharedFlight } from '../shared-flight';

const SHARED_FLIGHT_MAX_AGE_MS = 10_000; // the helper's default limit

// CANCELLED-LEADER-1: the shared read of a Worker must survive a first caller that is cancelled, and a follower must never
// wait on a read that is dead. Counts of loads show the sharing itself is unchanged.

const never = () => new Promise<never>(() => undefined);

describe('SharedFlight', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('shares one read between concurrent callers (the database load does not grow)', async () => {
    const flight = new SharedFlight<number>();
    const load = vi.fn(async () => {
      await new Promise(r => setTimeout(r, 50));
      return 7;
    });
    const all = Promise.all(Array.from({ length: 20 }, () => flight.run('k', load)));
    await vi.advanceTimersByTimeAsync(60);
    expect(await all).toEqual(Array(20).fill(7));
    expect(load).toHaveBeenCalledTimes(1);
    expect(flight.size).toBe(0);
  });

  it('half 1: the leader read is handed to waitUntil, once, and is the real read', async () => {
    const flight = new SharedFlight<string>();
    const handed: Promise<unknown>[] = [];
    const load = vi.fn(async () => 'v');
    const first = runWithWaitUntil(
      p => handed.push(p),
      () => flight.run('k', load)
    );
    const follower = runWithWaitUntil(
      p => handed.push(p),
      () => flight.run('k', load)
    );
    expect(handed).toHaveLength(1);
    expect(await first).toBe('v');
    expect(await follower).toBe('v');
    expect(await handed[0]).toBe('v'); // the real read (waitUntil's copy swallows a rejection, see the failure test)
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('half 1: the first caller is cancelled (its request ends) while the read is open: followers still get the value, one read', async () => {
    const flight = new SharedFlight<string>();
    const kept: Promise<unknown>[] = [];
    let finish!: (v: string) => void;
    const load = vi.fn(() => new Promise<string>(r => (finish = r)));
    // request 1 starts the read and then goes away: nobody awaits its result
    runWithWaitUntil(
      p => kept.push(p),
      () => void flight.run('k', load).catch(() => undefined)
    );
    const followers = Array.from({ length: 10 }, () => flight.run('k', load));
    await vi.advanceTimersByTimeAsync(1_000);
    finish('late');
    expect(await Promise.all(followers)).toEqual(Array(10).fill('late'));
    expect(load).toHaveBeenCalledTimes(1);
    expect(kept).toHaveLength(1);
  });

  it('clears its entry when the read settles, by itself, on success and on failure', async () => {
    const flight = new SharedFlight<number>();
    expect(await flight.run('a', async () => 1)).toBe(1);
    expect(flight.size).toBe(0);
    await expect(
      flight.run('b', async () => {
        throw new Error('boom');
      })
    ).rejects.toThrow('boom');
    expect(flight.size).toBe(0);
    const again = vi.fn(async () => 2);
    expect(await flight.run('b', again)).toBe(2);
    expect(again).toHaveBeenCalledTimes(1);
  });

  it('errors pass through to every follower unchanged (no hidden retry)', async () => {
    const flight = new SharedFlight<number>();
    const err = new Error('db down');
    const load = vi.fn(async () => {
      await new Promise(r => setTimeout(r, 10));
      throw err;
    });
    const all = Promise.allSettled([
      flight.run('k', load),
      flight.run('k', load),
      flight.run('k', load),
    ]);
    await vi.advanceTimersByTimeAsync(20);
    expect((await all).map(r => (r.status === 'rejected' ? r.reason : 'ok'))).toEqual([
      err,
      err,
      err,
    ]);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('half 2: a follower stops waiting on a dead read at the age limit and reads again, once for all of them', async () => {
    const flight = new SharedFlight<string>();
    const dead = vi.fn(never);
    void flight.run('k', dead); // a leader that will never settle, in spite of waitUntil
    const live = vi.fn(async () => 'fresh');
    const followers = Array.from({ length: 10 }, () => flight.run('k', live));
    await vi.advanceTimersByTimeAsync(SHARED_FLIGHT_MAX_AGE_MS - 1);
    expect(live).not.toHaveBeenCalled(); // still inside the limit: they share the (dead) read
    await vi.advanceTimersByTimeAsync(2);
    expect(await Promise.all(followers)).toEqual(Array(10).fill('fresh'));
    expect(live).toHaveBeenCalledTimes(1); // one new read, not ten
    expect(dead).toHaveBeenCalledTimes(1);
    expect(flight.size).toBe(0);
  });

  it('half 2: a caller that arrives after the limit never joins the dead entry', async () => {
    const flight = new SharedFlight<string>();
    void flight.run('k', never);
    await vi.advanceTimersByTimeAsync(SHARED_FLIGHT_MAX_AGE_MS + 1);
    expect(flight.peek('k')).toBeUndefined();
    const live = vi.fn(async () => 'fresh');
    expect(await flight.run('k', live)).toBe('fresh');
    expect(live).toHaveBeenCalledTimes(1);
  });

  it('delete / deletePrefix / clear: an invalidated key is never joined; the old read cannot remove the newer entry', async () => {
    const flight = new SharedFlight<string>();
    let finishOld!: (v: string) => void;
    void flight.run('p:1', () => new Promise<string>(r => (finishOld = r)));
    void flight.run('q:1', never);
    flight.delete('p:1');
    const fresh = vi.fn(() => new Promise<string>(() => undefined));
    void flight.run('p:1', fresh);
    expect(fresh).toHaveBeenCalledTimes(1);
    finishOld('old');
    await vi.advanceTimersByTimeAsync(0);
    expect(flight.peek('p:1')).toBeDefined(); // the newer entry survives the old read settling
    flight.deletePrefix('p:');
    expect(flight.peek('p:1')).toBeUndefined();
    expect(flight.peek('q:1')).toBeDefined();
    flight.clear();
    expect(flight.size).toBe(0);
  });
});
