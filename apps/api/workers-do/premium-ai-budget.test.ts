import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import {
  premiumShard,
  premiumShardCap,
  type PremiumClaim,
  type PremiumSettle,
  type PremiumSettleResult,
} from '../src/lib/ai/premium-budget';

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

  describe('settle down to real usage', () => {
    const used = async (stub: DurableObjectStub, storeId: string) =>
      runInDurableObject(stub, (_i, state) => ({
        platform: Number(
          state.storage.sql.exec('SELECT used FROM premium_ai_budget_day').one().used
        ),
        store: Number(
          state.storage.sql
            .exec('SELECT used FROM premium_ai_budget_stores WHERE id=?', storeId)
            .one().used
        ),
      }));
    const settle = (c: PremiumClaim, actual: number, over: Partial<PremiumSettle> = {}) => ({
      storeId: c.storeId,
      attemptId: c.attemptId,
      day: c.day,
      shard: c.shard,
      actual,
      ...over,
    });
    const api = (s: DurableObjectStub) =>
      s as DurableObjectStub & { settle(x: PremiumSettle): Promise<PremiumSettleResult> };

    it('lowers the store and shard counters by exactly reserved - actual, once', async () => {
      const c = base('store-settle', 40);
      const stub = target('settle', c.shard);
      expect(await stub.claim(c)).toBe(true);
      expect(await used(stub, c.storeId)).toEqual({ platform: 40, store: 40 });
      expect(await api(stub).settle(settle(c, 15))).toEqual({
        status: 'refunded',
        refund: 25,
        reserved: 40,
      });
      expect(await used(stub, c.storeId)).toEqual({ platform: 15, store: 15 });
      // retry, and a concurrent pair with another figure: still one settle
      expect((await api(stub).settle(settle(c, 15))).status).toBe('duplicate');
      expect((await api(stub).settle(settle(c, 1))).status).toBe('duplicate');
      expect(await used(stub, c.storeId)).toEqual({ platform: 15, store: 15 });
      // the freed capacity is real: 65 more fit under the 80 store cap
      expect(await stub.claim(base(c.storeId, 65))).toBe(true);
    });

    it('gives back 0 for invalid usage and clamps over-reservation usage', async () => {
      const c = base('store-clamp', 30);
      const stub = target('clamp', c.shard);
      expect(await stub.claim(c)).toBe(true);
      for (const actual of [0, -5, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 2]) {
        expect((await api(stub).settle(settle(c, actual))).status).toBe('invalid');
      }
      expect(['stale', 'invalid']).toContain(
        (await api(stub).settle(settle(c, 10, { storeId: 'someone-else' }))).status
      );
      expect(await used(stub, c.storeId)).toEqual({ platform: 30, store: 30 });
      expect(await api(stub).settle(settle(c, 31))).toEqual({
        status: 'over',
        refund: 0,
        reserved: 30,
      });
      expect(await used(stub, c.storeId)).toEqual({ platform: 30, store: 30 });
      // an over settle is final: a later smaller figure cannot refund
      expect((await api(stub).settle(settle(c, 5))).status).toBe('duplicate');
      expect(await used(stub, c.storeId)).toEqual({ platform: 30, store: 30 });
    });

    it('settling exactly the reservation, an unknown claim and a never-claimed id change nothing', async () => {
      const c = base('store-exact', 20);
      const stub = target('exact', c.shard);
      expect(await stub.claim(c)).toBe(true);
      expect((await api(stub).settle(settle(c, 20))).status).toBe('exact');
      expect(
        (await api(stub).settle({ ...settle(c, 5), attemptId: crypto.randomUUID() })).status
      ).toBe('unknown');
      expect(await used(stub, c.storeId)).toEqual({ platform: 20, store: 20 });
    });

    it('ignores a settle from another UTC day and never credits a rolled-over day', async () => {
      const c = base('store-cross-day', 40);
      const stub = target('crossday', c.shard);
      expect(await stub.claim(c)).toBe(true);
      expect((await api(stub).settle(settle(c, 5, { day: c.day - 1 }))).status).toBe('stale');
      expect((await api(stub).settle(settle(c, 5, { day: c.day + 1 }))).status).toBe('stale');
      // the shard has rolled to a later open day: the old reservation is not credited
      await runInDurableObject(stub, (_i, state) => {
        state.storage.sql.exec('UPDATE premium_ai_budget_day SET day=? WHERE id=1', c.day + 1);
      });
      expect((await api(stub).settle(settle(c, 5))).status).toBe('stale');
      // the day closed by the alarm: reservations are gone, nothing is credited
      await runInDurableObject(stub, (_i, state) => {
        state.storage.sql.exec('UPDATE premium_ai_budget_day SET day=? WHERE id=1', c.day);
        state.storage.sql.exec('UPDATE premium_ai_budget_day SET closed=1 WHERE id=1');
      });
      expect((await api(stub).settle(settle(c, 5))).status).toBe('stale');
      await runInDurableObject(stub, (_i, state) => {
        expect(state.storage.sql.exec('SELECT used FROM premium_ai_budget_day').one().used).toBe(
          40
        );
      });
    });

    it('works against a shard whose attempts table predates the reservations (no row, no refund)', async () => {
      const c = base('store-legacy', 40);
      const stub = target('legacy', c.shard);
      expect(await stub.claim(c)).toBe(true);
      await runInDurableObject(stub, (_i, state) => {
        state.storage.sql.exec('DELETE FROM premium_ai_budget_reservations');
      });
      expect((await api(stub).settle(settle(c, 5))).status).toBe('unknown');
      expect(await used(stub, c.storeId)).toEqual({ platform: 40, store: 40 });
    });
  });

  it('partitions every cap unit exactly once across shards', () => {
    expect(
      Array.from({ length: 8 }, (_, i) => premiumShardCap(803, i)).reduce((n, cap) => n + cap, 0)
    ).toBe(803);
  });
});
