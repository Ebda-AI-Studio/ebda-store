import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { premiumShard, premiumShardCap, type PremiumClaim } from '../src/lib/ai/premium-budget';

const platformCap = 800;
const storeCap = 80; // 10% of the platform, smaller than one shard's allocation
const day = Math.floor(Date.now() / 86_400_000);
const base = (storeId: string, cost: number): PremiumClaim => ({
  storeId,
  cost,
  platformCap,
  storeCap,
  day,
  attemptId: crypto.randomUUID(),
  shard: premiumShard(storeId),
});
const target = (label: string, shard: number) => {
  const ns = (env as unknown as { PREMIUM_AI_BUDGET: DurableObjectNamespace }).PREMIUM_AI_BUDGET;
  return ns.get(ns.idFromName(label + shard)) as DurableObjectStub & {
    claim(c: PremiumClaim): Promise<boolean>;
  };
};

describe('premium spend guard with real SQLite Durable Objects', () => {
  it('atomically caps a concurrent heavy tenant at 10%, leaving room in its shard for another store', async () => {
    const heavy = 'store-heavy';
    const shard = premiumShard(heavy);
    const stub = target('heavy', shard);
    const attempts = await Promise.all(
      Array.from({ length: 16 }, () => stub.claim(base(heavy, 10)))
    );
    expect(attempts.filter(Boolean)).toHaveLength(8);
    const neighbor = Array.from({ length: 16 }, (_, i) => `neighbor-${i}`).find(
      s => premiumShard(s) === shard
    )!;
    expect(await stub.claim(base(neighbor, 20))).toBe(true);
    expect(await stub.claim(base(neighbor, 1))).toBe(false);
  });

  it('debits a duplicate attempt once and never reauthorizes stale or inconsistent claims', async () => {
    const claim = base('store-replay', 40);
    const stub = target('replay', claim.shard);
    expect(await Promise.all([stub.claim(claim), stub.claim(claim)])).toEqual([true, false]);
    expect(await stub.claim({ ...base(claim.storeId, 1), day: day - 1 })).toBe(false);
    expect(await stub.claim({ ...base(claim.storeId, 1), platformCap: platformCap + 1 })).toBe(
      false
    );
    expect(await stub.claim(base(claim.storeId, 40))).toBe(true);
    expect(await stub.claim(base(claim.storeId, 1))).toBe(false);
  });

  it('schedules idle cleanup and the alarm removes only expired identifiers', async () => {
    const claim = base('store-idle', 20);
    const stub = target('idle', claim.shard);
    expect(await stub.claim(claim)).toBe(true);
    await runInDurableObject(stub, async (instance, state) => {
      const { storage } = state;
      expect(await storage.getAlarm()).toBe((claim.day + 1) * 86_400_000);
      await (instance as unknown as { alarm(): Promise<void> }).alarm();
      expect(storage.sql.exec('SELECT id FROM premium_ai_budget_stores').toArray()).toHaveLength(1);
      expect(storage.sql.exec('SELECT id FROM premium_ai_budget_attempts').toArray()).toHaveLength(
        1
      );
      storage.sql.exec('UPDATE premium_ai_budget_day SET day=? WHERE id=1', claim.day - 1);
    });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    await runInDurableObject(stub, (_instance, state) => {
      expect(
        state.storage.sql.exec('SELECT id FROM premium_ai_budget_stores').toArray()
      ).toHaveLength(0);
      expect(
        state.storage.sql.exec('SELECT id FROM premium_ai_budget_attempts').toArray()
      ).toHaveLength(0);
      expect(state.storage.sql.exec('SELECT used FROM premium_ai_budget_day').one().used).toBe(20);
    });
  });

  it('partitions every cap unit exactly once across shards', () => {
    expect(
      Array.from({ length: 8 }, (_, i) => premiumShardCap(803, i)).reduce((n, cap) => n + cap, 0)
    ).toBe(803);
  });
});
