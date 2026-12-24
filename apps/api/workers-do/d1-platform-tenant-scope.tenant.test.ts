/**
 * D1-SCOPE-1 (D09-033): the ONE tenant layer for the platform models served by D1. RLS and the Prisma tenant guard never see a
 * D1-served call, so `platformRouter.route` applies `scopeForD1`. Two real stores on the real platform D1 schema; the assertions
 * are the ones the Postgres RLS test (`store_subscriptions is tenant-isolated`) made, plus the narrowing the router now does.
 * Mutation: delete the `scopeForD1` call in services/platform/router.ts and this file goes red.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { env, applyD1Migrations } from 'cloudflare:test';
import {
  ambientScope,
  createPostgresRemovedClient,
  prisma,
  runInOperatorScope,
  runInStoreScope,
  runInUserScope,
  runWithRequestDb,
  withStore,
} from '@ebda/database';
import { DEFAULT_PLAN_SEEDS } from '@ebda/shared';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';
import '../src/services/platform/router';
import '../src/lib/store-scope-resolver';
import { configureIdentityClient } from '../src/lib/identity-client';
import { asOperator } from '../src/lib/platform-scope';
import { materializeDeliveries, userLegalRecord } from '../src/services/legal-notice.service';

const e = env as unknown as { PLATFORM_DB: D1Database; TEST_PLATFORM_MIGRATIONS: unknown[] };
const req = <T>(f: () => Promise<T>) =>
  runWithRequestDb(() => createPostgresRemovedClient(() => undefined), f);
const d1 = <T>(f: () => Promise<T>) => req(f);

async function makeStore(plan: string) {
  const id = crypto.randomUUID();
  await e.PLATFORM_DB.prepare(
    "INSERT INTO stores (id, name, slug, owner_id, status, storage_backend) VALUES (?1, ?1, ?1, ?2, 'active', 'do')"
  )
    .bind(id, crypto.randomUUID())
    .run();
  await e.PLATFORM_DB.prepare(
    'INSERT INTO store_subscriptions (id, store_id, plan_code, status) VALUES (?1, ?2, ?3, ?4)'
  )
    .bind(crypto.randomUUID(), id, plan, 'active')
    .run();
  await e.PLATFORM_DB.prepare(
    'INSERT INTO store_features (id, store_id, feature_key, enabled) VALUES (?1, ?2, ?3, 1)'
  )
    .bind(crypto.randomUUID(), id, 'whatsapp')
    .run();
  return id;
}

describe('D1 platform tables are scoped to the ambient store (D09-033)', () => {
  let A: string;
  let B: string;
  beforeAll(async () => {
    setCfBindings(e as unknown as CfBindings);
    await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never);
    for (const [i, k] of [
      'billing',
      'access',
      'platform',
      'inbox',
      'ai-usage',
      'analytics',
      'payments',
      'ops',
      'audit',
    ].entries())
      await e.PLATFORM_DB.prepare(
        'INSERT OR REPLACE INTO system_settings (id, key, value) VALUES (?1, ?2, \'{"on":true}\')'
      )
        .bind(`scope-marker-${i}`, `platform_cutover.${k}`)
        .run();
    for (const p of DEFAULT_PLAN_SEEDS)
      await e.PLATFORM_DB.prepare(
        'INSERT OR IGNORE INTO plans (id, code, name_en, name_ar, feature_tier, limits, price_monthly_minor, price_yearly_minor, is_public) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)'
      )
        .bind(
          `plan-${p.code}`,
          p.code,
          p.nameEn,
          p.nameAr,
          p.featureTier,
          JSON.stringify(p.limits),
          p.priceMonthlyMinor,
          p.priceYearlyMinor,
          p.isPublic ? 1 : 0
        )
        .run();
    A = await makeStore('free');
    B = await makeStore('growth');
    await makeStore('basic'); // a third store, so "only mine" is not "two rows"
  });

  it("store A cannot read, update or insert for store B's subscription", async () => {
    const seenByA = await d1(() => withStore(A, tx => tx.storeSubscription.findMany()));
    expect(seenByA.map(s => s.storeId)).toEqual([A]);
    // naming another store is refused (the Postgres guard's rule), never answered with B's row
    await expect(
      d1(() => withStore(A, tx => tx.storeSubscription.findUnique({ where: { storeId: B } })))
    ).rejects.toThrow(/cross-store/);

    const upd = await d1(() =>
      withStore(A, tx =>
        tx.storeSubscription.updateMany({ where: { storeId: B }, data: { planCode: 'comped' } })
      )
    ).catch(err => err);
    // naming another store is refused outright (the Postgres guard's rule), so nothing moved
    expect(upd).toBeInstanceOf(Error);
    expect(
      (
        await d1(() =>
          withStore(B, tx => tx.storeSubscription.findUnique({ where: { storeId: B } }))
        )
      )?.planCode
    ).toBe('growth');

    await expect(
      d1(() =>
        withStore(A, tx => tx.storeSubscription.create({ data: { storeId: B, planCode: 'free' } }))
      )
    ).rejects.toThrow(/another store/);
  });

  it('an unfiltered read, count and update touch only the ambient store', async () => {
    expect(await d1(() => withStore(A, tx => tx.storeFeature.count()))).toBe(1);
    const own = await d1(() => withStore(A, tx => tx.storeFeature.findMany()));
    expect(own.map(f => f.storeId)).toEqual([A]);
    // an update that names no store is narrowed to A: B's row is untouched
    const r = await d1(() =>
      withStore(A, tx => tx.storeFeature.updateMany({ where: {}, data: { enabled: false } }))
    );
    expect(r.count).toBe(1);
    expect(
      (await d1(() => withStore(B, tx => tx.storeFeature.findMany()))).every(f => f.enabled)
    ).toBe(true);
  });

  it('a lookup by another store’s row id misses; a create that names no store is stamped with the ambient one', async () => {
    const bRow = (await d1(() => withStore(B, tx => tx.storeFeature.findMany())))[0];
    expect(
      await d1(() => withStore(A, tx => tx.storeFeature.findFirst({ where: { id: bRow.id } })))
    ).toBeNull();
    const made = await d1(() =>
      withStore(A, tx =>
        tx.storeFeature.create({ data: { featureKey: 'stamped', enabled: true } as never })
      )
    );
    expect(made.storeId).toBe(A);
  });

  it('a nested or moving write into another store is refused', async () => {
    await expect(
      d1(() => withStore(A, tx => tx.storeFeature.updateMany({ where: {}, data: { storeId: B } })))
    ).rejects.toThrow(/another store/);
  });

  it('an OR member can never widen the scope', async () => {
    const rows = await d1(() =>
      withStore(A, tx =>
        tx.storeSubscription.findMany({ where: { OR: [{ storeId: B }, { planCode: 'growth' }] } })
      )
    );
    expect(rows.every(r => r.storeId === A)).toBe(true);
  });

  it('an unknown or malformed store id throws, never "the first store"', async () => {
    await expect(
      d1(() => withStore('not-a-uuid', tx => tx.storeSubscription.findMany()))
    ).rejects.toThrow();
    await expect(
      d1(() => withStore(crypto.randomUUID(), tx => tx.storeSubscription.findMany()))
    ).rejects.toThrow();
  });

  it('global models are untouched by the scope', async () => {
    const plans = await d1(() => withStore(A, tx => tx.plan.findMany()));
    expect(plans.length).toBeGreaterThan(3);
  });

  it('a contextless call (no store, no user) still runs in this phase and sees what it did before', async () => {
    expect(ambientScope().storeId).toBeUndefined();
    const all = await d1(() => prisma.storeSubscription.findMany());
    expect(all.length).toBeGreaterThanOrEqual(3);
  });

  it("the operator scope writes and reads other users' rows; a user scope sees only its own", async () => {
    const [op, u1, u2] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    const where = { docKey: 'scope-doc', version: '1' };
    await d1(() =>
      runInOperatorScope(op, () =>
        prisma.legalNoticeDelivery.createMany({
          data: [u1, u2].map(userId => ({ userId, ...where })),
        })
      )
    );
    const all = await d1(() =>
      runInOperatorScope(op, () => prisma.legalNoticeDelivery.findMany({ where }))
    );
    expect(all.map(r => r.userId).sort()).toEqual([u1, u2].sort());
    const own = await d1(() =>
      runInUserScope(u1, () => prisma.legalNoticeDelivery.findMany({ where }))
    );
    expect(own.map(r => r.userId)).toEqual([u1]);
  });

  it('a user reads only their own legal acceptances and cannot read, write or update for another user', async () => {
    const [u1, u2] = [crypto.randomUUID(), crypto.randomUUID()];
    const doc = { docKey: `scope-acc-${u1.slice(0, 6)}`, version: '1' };
    for (const userId of [u1, u2]) {
      await d1(() =>
        runInUserScope(userId, () =>
          prisma.legalAcceptance.create({ data: { userId, ...doc, source: 'signup' } })
        )
      );
      await d1(() =>
        runInUserScope(userId, () =>
          prisma.legalNoticeDelivery.create({ data: { userId, ...doc } })
        )
      );
    }
    const asU1 = <T>(f: () => Promise<T>) => d1(() => runInUserScope(u1, f));

    const seen = await asU1(() => prisma.legalAcceptance.findMany({ where: doc }));
    expect(seen.map(r => r.userId)).toEqual([u1]);

    const theirs = { userId: u2, docKey: `${doc.docKey}-planted`, version: '1' };
    for (const attempt of [
      () => prisma.legalAcceptance.create({ data: { ...theirs, source: 'signup' } }),
      () => prisma.legalNoticeDelivery.create({ data: theirs }),
      () => prisma.legalAcceptance.findMany({ where: { userId: u2 } }),
      () =>
        prisma.legalNoticeDelivery.updateMany({
          where: { userId: u2 },
          data: { status: 'sent' },
        }),
    ])
      await expect(asU1(attempt)).rejects.toThrow(/another user/);

    const rowsOfU2 = await e.PLATFORM_DB.prepare(
      'SELECT doc_key, status FROM legal_notice_deliveries WHERE user_id = ?1'
    )
      .bind(u2)
      .all<{ doc_key: string; status: string }>();
    expect(rowsOfU2.results).toEqual([{ doc_key: doc.docKey, status: 'queued' }]);
    const planted = await e.PLATFORM_DB.prepare(
      'SELECT 1 FROM legal_acceptances WHERE doc_key = ?1'
    )
      .bind(theirs.docKey)
      .all();
    expect(planted.results).toHaveLength(0);
  });

  it('asOperator: a notice send queues every recipient and reads their acceptances; anyone else is refused', async () => {
    const op = crypto.randomUUID();
    const owners = await e.PLATFORM_DB.prepare('SELECT owner_id FROM stores WHERE id IN (?1, ?2)')
      .bind(A, B)
      .all<{ owner_id: string }>();
    const [u1, u2] = owners.results.map(r => r.owner_id);
    // the identity service: one super admin, the two shop owners, everyone else a customer
    const role = (id: string) =>
      id === op ? 'super_admin' : id === u1 || id === u2 ? 'store_admin' : 'customer';
    const account = (id: string) => ({
      id,
      email: `${id}@example.com`,
      firstName: 'T',
      lastName: 'T',
      role: role(id),
      status: 'active',
    });
    configureIdentityClient({
      getAccountState: async (id: string) => account(id),
      getAccountsBrief: async (ids: string[]) => ids.map(account),
    } as never);
    try {
      const doc = { docKey: 'terms', version: 'scope-op' };
      const send = await d1(() => prisma.legalNoticeSend.create({ data: { ...doc, sentBy: op } }));
      await d1(() =>
        runInUserScope(u1, () =>
          prisma.legalAcceptance.create({ data: { userId: u1, ...doc, source: 'notice_ack' } })
        )
      );

      const sent = await d1(() => materializeDeliveries(op, send.id, doc.docKey, doc.version));
      expect(sent).toEqual({ ok: true, recipientCount: 2, queued: 2 });
      const rows = await d1(() =>
        asOperator(op, () => prisma.legalNoticeDelivery.findMany({ where: doc }))
      );
      expect(rows.map(r => r.userId).sort()).toEqual([u1, u2].sort());

      const record = await d1(() => userLegalRecord(op, u1));
      expect(record.acceptances.map(a => a.version)).toEqual([doc.version]);
      await expect(d1(() => userLegalRecord(u2, u1))).rejects.toThrow(/not an active super_admin/);
    } finally {
      configureIdentityClient(undefined);
    }
  });

  it('runInStoreScope carries the same scope as withStore', async () => {
    const rows = await d1(() => runInStoreScope(B, () => prisma.storeSubscription.findMany()));
    expect(rows.map(r => r.storeId)).toEqual([B]);
  });
});
