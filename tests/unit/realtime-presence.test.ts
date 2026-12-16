import { describe, expect, it, vi } from 'vitest';
import { hasPresence, markPresent } from '../../apps/api/src/cf/realtime-presence';

describe('realtime presence markers (COST-LIMITS-1216 (d))', () => {
  it('mark writes the room key with a long TTL; has reads it', async () => {
    const store = new Map<string, string>();
    const put = vi.fn(async (k: string, v: string) => void store.set(k, v));
    const kv = { put, get: async (k: string) => store.get(k) ?? null } as never;
    expect(await hasPresence(kv, 'store:s1')).toBe(false);
    await markPresent(kv, 'store:s1');
    expect(put).toHaveBeenCalledWith('rt:presence:store:s1', '1', { expirationTtl: 7 * 24 * 3600 });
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
});
