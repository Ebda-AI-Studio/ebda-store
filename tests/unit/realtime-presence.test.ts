import { describe, expect, it, vi } from 'vitest';
import { hasPresence, markPresent } from '../../apps/api/src/cf/realtime-presence';

describe('realtime presence markers (COST-LIMITS-1216 (d))', () => {
  it('mark writes the room key with a long TTL; has reads it', async () => {
    const store = new Map<string, string>();
    const put = vi.fn(async (k: string, v: string) => void store.set(k, v));
    const kv = { put, get: async (k: string) => store.get(k) ?? null } as never;
    expect(await hasPresence(kv, 'store:s1')).toBe(false);
    await markPresent(kv, 'store:s1');
    expect(put).toHaveBeenCalledWith('rt:presence:store:s1', expect.stringMatching(/^\d+$/), {
      expirationTtl: 7 * 24 * 3600,
    });
    expect(await hasPresence(kv, 'store:s1')).toBe(true);
    expect(await hasPresence(kv, 'store:s2')).toBe(false);
  });

  it('every doubt counts as present, and a failed write never throws', async () => {
    expect(await hasPresence(undefined, 'store:s1')).toBe(true);
    const down = {
      get: async () => {
        throw new Error('kv');
      },
      put: async () => {
        throw new Error('kv');
      },
    } as never;
    expect(await hasPresence(down, 'store:s1')).toBe(true);
    await expect(markPresent(down, 'store:s1')).resolves.toBeUndefined();
    await expect(markPresent(undefined, 'store:s1')).resolves.toBeUndefined();
  });

  it('a first put that fails is retried once, so one blip does not leave the room unmarked', async () => {
    const store = new Map<string, string>();
    let n = 0;
    const put = vi.fn(async (k: string, v: string) => {
      if (n++ === 0) throw new Error('kv blip');
      store.set(k, v);
    });
    const kv = { put, get: async (k: string) => store.get(k) ?? null } as never;
    await markPresent(kv, 'store:s9');
    expect(put).toHaveBeenCalledTimes(2);
    expect(await hasPresence(kv, 'store:s9')).toBe(true);
  });

  it('writes only when the marker is missing or older than a day (KV writes are billed)', async () => {
    const store = new Map<string, string>();
    const put = vi.fn(async (k: string, v: string) => void store.set(k, v));
    const kv = { put, get: async (k: string) => store.get(k) ?? null } as never;
    const t0 = Date.UTC(2026, 11, 16, 10);
    await markPresent(kv, 'user:u1', t0);
    expect(put).toHaveBeenCalledTimes(1);
    await markPresent(kv, 'user:u1', t0 + 3600_000); // an hour later: a read, no write
    await markPresent(kv, 'user:u1', t0 + 23 * 3600_000);
    expect(put).toHaveBeenCalledTimes(1);
    await markPresent(kv, 'user:u1', t0 + 25 * 3600_000); // older than a day: refreshed
    expect(put).toHaveBeenCalledTimes(2);
    await markPresent(kv, 'user:u2', t0 + 3600_000); // another room: its own marker
    expect(put).toHaveBeenCalledTimes(3);
  });
});
