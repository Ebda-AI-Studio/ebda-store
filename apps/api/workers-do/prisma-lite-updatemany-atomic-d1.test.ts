import { beforeAll, describe, expect, it } from 'vitest';
import { env, applyD1Migrations } from 'cloudflare:test';
import { createD1Client } from '@ebda-src/repo';
import meta from '@ebda-src/prisma-meta';

// The prisma-lite `updateMany` on the REAL platform D1 (workerd, Rule M11) is ONE conditional statement, so it is a real
// compare-and-set. It used to be `SELECT id ... WHERE <predicate>` and then `UPDATE ... WHERE id = ?` with no predicate in the write.
// The interleave is made exact: the D1 binding the client writes through runs a hook just BEFORE its first write statement, and the hook
// changes the row the way a concurrent request would (an approval taking a claim). The node:sqlite twin is
// packages/repo/test/d1-updatemany-atomic.test.ts.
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
const client = createD1Client(meta as never, wrapped as never) as Record<string, any>;

async function store() {
  const id = crypto.randomUUID();
  await e.PLATFORM_DB.prepare(
    "INSERT INTO stores (id, name, slug, owner_id, plan, storage_backend) VALUES (?1, ?1, ?1, ?2, 'starter', 'do')"
  )
    .bind(id, `owner-${++seq}`)
    .run();
  return id;
}
async function claim(storeId: string) {
  const id = crypto.randomUUID();
  await e.PLATFORM_DB.prepare(
    `INSERT INTO manual_payment_claims (id, store_id, plan_code, billing_interval, amount_minor, payment_reference, payer_reference)
     VALUES (?1, ?2, 'addon:feature:bundles', 'monthly', 5000, ?3, ?4)`
  )
    .bind(id, storeId, `ref-${id}`, `payer-${id}`)
    .run();
  return id;
}
const row = async (id: string) =>
  (await e.PLATFORM_DB.prepare(
    'SELECT status, reviewed_by FROM manual_payment_claims WHERE id = ?1'
  )
    .bind(id)
    .first()) as { status: string; reviewed_by: string | null };

describe('prisma-lite D1 updateMany is a real compare-and-set on the platform D1', () => {
  beforeAll(async () => {
    await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never);
  });

  it('a row whose predicate stops holding between the match and the write is NOT updated (count 0)', async () => {
    const s = await store();
    const id = await claim(s);
    beforeWrite = async () => {
      // a concurrent approval takes the claim
      await e.PLATFORM_DB.prepare(
        "UPDATE manual_payment_claims SET reviewed_by = 'admin-1' WHERE id = ?1"
      )
        .bind(id)
        .run();
    };
    const out = await client.manualPaymentClaim.updateMany({
      where: { id, storeId: s, status: 'pending', reviewedBy: null },
      data: { status: 'rejected', reviewedBy: 'admin-2' },
    });
    expect(beforeWrite).toBeNull(); // the hook really ran, before the write
    expect(out).toEqual({ count: 0 });
    expect(await row(id)).toEqual({ status: 'pending', reviewed_by: 'admin-1' }); // the approval's take stands
  });

  it('deleteMany: a row whose predicate stops holding between the match and the delete is NOT deleted (count 0)', async () => {
    const s = await store();
    const id = await claim(s);
    beforeWrite = async () => {
      // a concurrent approval takes the claim, so the undo's "still pending and unreviewed" no longer holds
      await e.PLATFORM_DB.prepare(
        "UPDATE manual_payment_claims SET status = 'confirmed' WHERE id = ?1"
      )
        .bind(id)
        .run();
    };
    const out = await client.manualPaymentClaim.deleteMany({
      where: { id, storeId: s, status: 'pending' },
    });
    expect(beforeWrite).toBeNull(); // the hook really ran, before the delete
    expect(out).toEqual({ count: 0 });
    expect(await row(id)).toEqual({ status: 'confirmed', reviewed_by: null }); // the claim survives
  });

  it('deleteMany without interference deletes exactly the matching rows and reports changes()', async () => {
    const s = await store();
    const a = await claim(s);
    const b = await claim(s);
    await e.PLATFORM_DB.prepare(
      "UPDATE manual_payment_claims SET status = 'rejected' WHERE id = ?1"
    )
      .bind(b)
      .run();
    expect(
      await client.manualPaymentClaim.deleteMany({ where: { storeId: s, status: 'pending' } })
    ).toEqual({ count: 1 });
    expect(await row(a)).toBeNull();
    expect((await row(b)).status).toBe('rejected');
  });

  it('with no interference it updates exactly the matching rows and reports changes()', async () => {
    const s = await store();
    const a = await claim(s);
    const b = await claim(s);
    await e.PLATFORM_DB.prepare(
      "UPDATE manual_payment_claims SET status = 'rejected' WHERE id = ?1"
    )
      .bind(b)
      .run();
    const out = await client.manualPaymentClaim.updateMany({
      where: { storeId: s, status: 'pending' },
      data: { reviewedBy: 'admin-1' },
    });
    expect(out).toEqual({ count: 1 });
    expect((await row(a)).reviewed_by).toBe('admin-1');
    expect((await row(b)).reviewed_by).toBeNull();
  });
});
