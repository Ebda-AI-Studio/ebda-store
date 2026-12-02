import { beforeAll, describe, expect, it } from 'vitest';
import { env, applyD1Migrations } from 'cloudflare:test';
import { createD1Client } from '@ebda-src/repo';
import meta from '@ebda-src/prisma-meta';
import { claimRequestedActivation, flipProviderReady } from '../src/services/provider-claims';

// The two provider compare-and-sets on the REAL platform D1 (workerd, Rule M11), run through the SAME functions production calls
// (src/services/provider-claims.ts), with the interleave made exact: the D1 binding the client writes through runs a hook just
// BEFORE its first write statement and changes the row the way a concurrent confirm would (the twin technique of
// prisma-lite-updatemany-atomic-d1.test.ts). Ruling PROVIDERS-ACTIVATION-3.
//   - the claim of a `requested` activation: a row that another confirm already took between the read and the write is NOT claimed;
//   - the auto "ready" flip: two operations flipping at once give exactly ONE winner (count is `changes()`), and so one alert.
const e = env as unknown as { PLATFORM_DB: D1Database; TEST_PLATFORM_MIGRATIONS: unknown[] };
let seq = 0;
let beforeWrite: null | (() => Promise<void>) = null;

/** the same database, except an armed hook runs once before the first write statement */
const wrapped = {
  prepare(sql: string) {
    const isWrite = !/^\s*select/i.test(sql);
    return {
      bind(...v: unknown[]) {
        const stmt = e.PLATFORM_DB.prepare(sql).bind(...v);
        const arm = async () => {
          if (!isWrite || !beforeWrite) return;
          const fire = beforeWrite;
          beforeWrite = null;
          await fire();
        };
        return {
          async all() {
            await arm();
            return stmt.all();
          },
          async run() {
            await arm();
            return stmt.run();
          },
        };
      },
    };
  },
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const client = createD1Client(meta as never, wrapped as never) as any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const plain = createD1Client(meta as never, e.PLATFORM_DB as never) as any;

async function store() {
  const id = crypto.randomUUID();
  await e.PLATFORM_DB.prepare(
    "INSERT INTO stores (id, name, slug, owner_id, plan, storage_backend) VALUES (?1, ?1, ?1, ?2, 'starter', 'do')"
  )
    .bind(id, `owner-${++seq}`)
    .run();
  return id;
}
async function requested(storeId: string, provider: string) {
  const id = crypto.randomUUID();
  await e.PLATFORM_DB.prepare(
    "INSERT INTO provider_activation_requests (id, store_id, provider, status) VALUES (?1, ?2, ?3, 'requested')"
  )
    .bind(id, storeId, provider)
    .run();
  return id;
}
const reqRow = async (id: string) =>
  (await e.PLATFORM_DB.prepare(
    'SELECT status, decided_by_id FROM provider_activation_requests WHERE id = ?1'
  )
    .bind(id)
    .first()) as { status: string; decided_by_id: string | null };
const verification = async (provider: string) =>
  (await e.PLATFORM_DB.prepare('SELECT ready_at FROM provider_verifications WHERE provider = ?1')
    .bind(provider)
    .first()) as { ready_at: number | null };

describe('provider claims on the platform D1', () => {
  beforeAll(async () => {
    await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never);
  });

  it('claim: a requested row is claimed by exactly one confirm (no interference: true, the row is activated)', async () => {
    const s = await store();
    const id = await requested(s, 'fawry');
    const won = await claimRequestedActivation(client, id, s, {
      status: 'activated',
      decidedById: 'u-win',
    });
    expect(won).toBe(true);
    expect(await reqRow(id)).toEqual({ status: 'activated', decided_by_id: 'u-win' });
    // the same claim again: the row is no longer `requested`, so it loses
    expect(
      await claimRequestedActivation(client, id, s, { status: 'activated', decidedById: 'u-late' })
    ).toBe(false);
    expect(await reqRow(id)).toEqual({ status: 'activated', decided_by_id: 'u-win' });
  });

  it('claim: a row another confirm took BETWEEN the read and the write is NOT claimed (false), and its winner stands', async () => {
    const s = await store();
    const id = await requested(s, 'fawry');
    beforeWrite = async () => {
      // the concurrent confirm wins the claim just before this one writes
      await e.PLATFORM_DB.prepare(
        "UPDATE provider_activation_requests SET status = 'activated', decided_by_id = 'racer' WHERE id = ?1"
      )
        .bind(id)
        .run();
    };
    const won = await claimRequestedActivation(client, id, s, {
      status: 'activated',
      decidedById: 'u-loser',
    });
    expect(beforeWrite).toBeNull(); // the hook really ran, before the write
    expect(won).toBe(false);
    expect(await reqRow(id)).toEqual({ status: 'activated', decided_by_id: 'racer' });
  });

  it('ready flip: two operations flipping at once give exactly ONE winner, and ready_at is written once', async () => {
    await e.PLATFORM_DB.prepare(
      "INSERT INTO provider_verifications (provider, kind, success_count) VALUES ('fawry', 'payments', 3)"
    ).run();
    const [a, b] = await Promise.all([
      flipProviderReady(plain, 'fawry', new Date(1_800_000_000_000)),
      flipProviderReady(plain, 'fawry', new Date(1_800_000_001_000)),
    ]);
    expect([a, b].filter(Boolean)).toHaveLength(1); // exactly one flipper, so exactly one alert
    const v = await verification('fawry');
    expect([1_800_000_000_000, 1_800_000_001_000]).toContain(v.ready_at);
    // a later flip changes nothing
    expect(await flipProviderReady(plain, 'fawry', new Date(1_900_000_000_000))).toBe(false);
    expect((await verification('fawry')).ready_at).toBe(v.ready_at);
  });

  it('ready flip: a provider another operation flipped BETWEEN the read and the write is NOT flipped again (false)', async () => {
    await e.PLATFORM_DB.prepare(
      "INSERT INTO provider_verifications (provider, kind) VALUES ('paymob', 'payments')"
    ).run();
    beforeWrite = async () => {
      await e.PLATFORM_DB.prepare(
        "UPDATE provider_verifications SET ready_at = 1700000000000 WHERE provider = 'paymob'"
      ).run();
    };
    const flipped = await flipProviderReady(client, 'paymob', new Date(1_800_000_000_000));
    expect(beforeWrite).toBeNull();
    expect(flipped).toBe(false);
    expect((await verification('paymob')).ready_at).toBe(1_700_000_000_000); // the first flip stands
  });
});
