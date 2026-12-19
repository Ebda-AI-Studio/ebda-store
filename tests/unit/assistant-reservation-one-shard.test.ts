/**
 * Both time buckets of one store's reservation live on ONE Durable Object shard, so reserving is one call (not two to two shards).
 */
import { describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ applyCalls: [] as Array<{ key: string; ops: unknown[][] }> }));

vi.mock('@api/cf/auth-state-client', async importOriginal => ({
  ...(await importOriginal<typeof import('@api/cf/auth-state-client')>()),
  applyOn: async (key: string, ops: unknown[][]) => {
    h.applyCalls.push({ key, ops });
    return ops.map(o => (o[0] === 'get' ? null : 1));
  },
}));
vi.mock('@api/services/redis.service', async () => {
  const { CfRedis } = await import('@api/cf/ioredis-cf');
  const client = new CfRedis();
  return { redis: { getClient: () => client, isAvailable: () => true } };
});
vi.mock('@api/lib/logger', () => ({
  default: { info: vi.fn(), debug: vi.fn(), error: vi.fn(), warn: vi.fn() },
}));

import { shardOf } from '@api/cf/auth-state-client';
import { RESERVE_BUCKET_MS, reserveTurn } from '@api/smart-layer/turn-reservation';

describe('the reservation of one store', () => {
  it('both buckets map to the same shard, for many stores, and stores still spread over shards', () => {
    const shards = new Set<number>();
    for (let n = 0; n < 200; n++) {
      const id = `store-${n}-0000`;
      const a = shardOf(`assistant:inflight:${id}:1000`);
      expect(shardOf(`assistant:inflight:${id}:999`)).toBe(a);
      expect(shardOf(`assistant:inflight:${id}:1001`)).toBe(a);
      shards.add(a);
    }
    expect(shards.size).toBeGreaterThan(8);
  });

  it('reserving is ONE call to the shard', async () => {
    h.applyCalls.length = 0;
    await reserveTurn('store-1', 5 * RESERVE_BUCKET_MS + 5);
    expect(h.applyCalls).toHaveLength(1);
  });
});
