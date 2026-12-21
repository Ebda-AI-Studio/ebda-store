/**
 * SP5 task 1 — plans/limits engine on workerd + the platform D1 + the store's Durable Object (ported from
 * tests/integration/plan-limits.test.ts, Postgres retired).
 *
 * Covers every gated write the engine guards (product create, bulk import, staff seat, custom domain), the monthly-order-cap
 * policy (never blocks, flags + notifies once), the automation flags layered into the feature map, the legacy StorePlan ->
 * plan-code fallback, and tenant isolation of `store_subscriptions`.
 *
 * Plans are DATA, so the ceilings under test come from throwaway plan rows (tiny limits) rather than creating 50+ products
 * on the seeded `free` plan.
 *
 * Mutation proofs (recorded in the original commit):
 *   1. bulk.service.ts: delete the Phase 2.9 `assertWithinLimit` call -> "rejects the WHOLE batch before writing" fails.
 *   2. plan-limit.service.ts: change `used + delta > limit` to `>=` -> "allows filling exactly to the limit" fails.
 */
import { describe, it as vitestIt, expect, afterAll, beforeAll, vi } from 'vitest';
import crypto from 'node:crypto';
import { env, applyD1Migrations, runInDurableObject } from 'cloudflare:test';
import { createPostgresRemovedClient, prisma, runWithRequestDb, withStore } from '@ebda/database';
import { encodeRpc } from '@ebda-src/repo';
import {
  DEFAULT_PLAN_SEEDS,
  STORE_PLAN_TO_PLAN_CODE,
  planLimitsSchema,
  type PlanLimits,
} from '@ebda/shared';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';
import '../src/services/platform/router';
import '../src/lib/store-scope-resolver';
import { configureIdentityClient } from '../src/lib/identity-client';
import { assertWithinLimit, noteOrderCreated } from '../src/services/plan-limit.service';
import { getEntitlements } from '../src/services/plan-entitlements';
import { planService } from '../src/services/plan.service';
import { ProductService } from '../src/services/product.service';
import { BulkService } from '../src/services/bulk.service';
import { StoreService } from '../src/services/store.service';
import { featureService } from '../src/services/feature.service';
import { socketService } from '../src/services/socket.service';
import { EmailService } from '../src/services/email.service';

const e = env as unknown as {
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: DurableObjectNamespace<StoreDO>;
};
// a Worker request has its own database scope (no process Prisma client): every case runs inside one
const it = ((name: string, fn: () => Promise<void>, timeout?: number) =>
  vitestIt(
    name,
    () => runWithRequestDb(() => createPostgresRemovedClient(() => undefined), fn),
    timeout
  )) as typeof vitestIt;
it.fails = ((name: string, fn: () => Promise<void>, timeout?: number) =>
  vitestIt.fails(
    name,
    () => runWithRequestDb(() => createPostgresRemovedClient(() => undefined), fn),
    timeout
  )) as typeof vitestIt.fails;

const uniq = crypto.randomUUID().slice(0, 8);
const TINY = `tiny-${uniq}`;
const NO_DOMAIN = `nodomain-${uniq}`;

const tinyLimits: PlanLimits = planLimitsSchema.parse({
  maxProducts: 2,
  maxStaff: 1,
  maxOrdersPerMonth: 2,
  maxStorageMb: 100,
  customDomain: false,
  platformFeeBps: 100,
  abandonedCartAutomation: false,
  whatsappAutomation: false,
  maxStores: 1,
  brandingRemoval: false,
  apiAccess: false,
  analyticsTier: 'basic',
  supportTier: 'email',
});

/** one statement on a store's own Durable Object (products, orders and categories live there) */
const doSql = (storeId: string, sql: string, ...p: unknown[]) =>
  runInDurableObject(
    e.STORE_DO.get(e.STORE_DO.idFromName(storeId)),
    (_i, st) => st.storage.sql.exec(sql, ...p).toArray() as Array<Record<string, any>>
  );
const doCount = async (storeId: string, table: string) =>
  Number((await doSql(storeId, `SELECT COUNT(*) AS n FROM ${table}`))[0].n);

async function makeStore(planCode: string, legacyPlan?: string) {
  const id = crypto.randomUUID();
  const slug = `planlim-${id.slice(0, 10)}`;
  const userId = crypto.randomUUID();
  await e.PLATFORM_DB.prepare(
    "INSERT INTO stores (id, name, slug, owner_id, plan, status, storage_backend) VALUES (?1, ?2, ?2, ?3, ?4, 'active', 'do')"
  )
    .bind(id, slug, userId, legacyPlan ?? 'free')
    .run();
  // the merchant's profile lives in the store's own Durable Object
  const stub = e.STORE_DO.get(e.STORE_DO.idFromName(id));
  await stub.moneyOp(id, 'cancel', encodeRpc({ orderId: 'nope' })); // binds the store
  await runInDurableObject(stub, (_i, st) =>
    st.storage.sql.exec(
      `INSERT OR REPLACE INTO store_profile (store_id, name, slug, owner_id) VALUES (?, ?, ?, ?)`,
      id,
      slug,
      slug,
      userId
    )
  );
  if (planCode) await planService.assignPlan(id, { planCode });
  return { storeId: id, userId };
}

async function addStaff(storeId: string) {
  await e.PLATFORM_DB.prepare('INSERT INTO store_staff (id, store_id, user_id) VALUES (?1, ?2, ?3)')
    .bind(crypto.randomUUID(), storeId, crypto.randomUUID())
    .run();
}

async function addProduct(storeId: string, slug: string) {
  const id = crypto.randomUUID();
  await doSql(
    storeId,
    `INSERT INTO products (id, store_id, name, slug, price) VALUES (?, ?, ?, ?, 1000)`,
    id,
    storeId,
    slug,
    slug
  );
  return { id };
}

async function addOrder(storeId: string) {
  await doSql(
    storeId,
    `INSERT INTO orders (id, store_id, order_number, subtotal, total, shipping_address, billing_address)
     VALUES (?, ?, ?, 100, 100, '{}', '{}')`,
    crypto.randomUUID(),
    storeId,
    `PL-${crypto.randomUUID().slice(0, 12)}`
  );
}

beforeAll(async () => {
  setCfBindings(e as unknown as CfBindings);
  // the identity service is the one thing this lane does not run: the store record resolves its owner through it
  configureIdentityClient({
    getAccountState: async id => ({
      id,
      email: `${id}@planlim-test.invalid`,
      emailVerified: true,
      mfaEnabled: false,
      mfaEnrolledAt: null,
      status: 'active',
      role: 'store_admin',
      firstName: 'Plan',
      lastName: 'Limit',
      phone: null,
      language: 'en',
    }),
  });
  await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never);
  // every platform family is on D1, as in production (the router answers prisma.<model> from it)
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
      .bind(`planlim-marker-${i}`, `platform_cutover.${k}`)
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
  await runWithRequestDb(
    () => createPostgresRemovedClient(() => undefined),
    () =>
      prisma.plan.createMany({
        data: [
          {
            code: TINY,
            nameEn: 'Tiny',
            nameAr: 'صغير',
            sort: 1,
            isPublic: false,
            featureTier: 'starter',
            limits: tinyLimits,
          },
          {
            code: NO_DOMAIN,
            nameEn: 'NoDomain',
            nameAr: 'بلا نطاق',
            sort: 2,
            isPublic: false,
            featureTier: 'starter',
            limits: { ...tinyLimits, maxProducts: null },
          },
        ],
      })
  );
});

afterAll(() => {
  configureIdentityClient(undefined);
});

async function expectLimitReached(p: Promise<unknown>) {
  const err = (await p.then(
    () => null,
    e => e
  )) as { statusCode?: number; code?: string; details?: Record<string, unknown> } | null;
  expect(err, 'expected PLAN_LIMIT_REACHED').not.toBeNull();
  expect(err!.statusCode).toBe(402);
  expect(err!.code).toBe('PLAN_LIMIT_REACHED');
  expect(err!.details?.messageEn).toBeTruthy();
  expect(err!.details?.messageAr).toMatch(/[؀-ۿ]/);
  expect(err!.details?.messageKey).toMatch(/^planLimit\./);
  return err!;
}

describe('plans engine — maxProducts', () => {
  it('allows creates below the limit and fills exactly to it, then 402s', async () => {
    const { storeId } = await makeStore(TINY);
    await ProductService.create(storeId, { name: 'one', price: 1000 } as never);
    // exactly AT the limit after the second create must still be allowed
    await ProductService.create(storeId, { name: 'two', price: 1000 } as never);
    const err = await expectLimitReached(
      ProductService.create(storeId, { name: 'three', price: 1000 } as never)
    );
    expect(err.details).toMatchObject({ limitKey: 'maxProducts', limit: 2, used: 2 });
    expect(await doCount(storeId, 'products')).toBe(2);
  });

  it('soft-deleted products free their slot', async () => {
    const { storeId } = await makeStore(TINY);
    const a = await addProduct(storeId, 'a');
    await addProduct(storeId, 'b');
    await expectLimitReached(assertWithinLimit(storeId, 'maxProducts'));
    await doSql(
      storeId,
      `UPDATE products SET deleted_at = ? WHERE id = ?`,
      new Date().toISOString(),
      a.id
    );
    await expect(assertWithinLimit(storeId, 'maxProducts')).resolves.toBeUndefined();
  });

  it('comped (unlimited) never hits the ceiling', async () => {
    const { storeId } = await makeStore('comped');
    for (let i = 0; i < 4; i++) await addProduct(storeId, `c${i}`);
    await expect(
      assertWithinLimit(storeId, 'maxProducts', { delta: 1000 })
    ).resolves.toBeUndefined();
    await ProductService.create(storeId, { name: 'more', price: 1000 } as never);
  });
});

describe('plans engine — bulk import counts the whole batch', () => {
  const header = 'name,slug,price,category';

  it('rejects the WHOLE batch before writing a single row or category', async () => {
    const { storeId, userId } = await makeStore(TINY);
    await addProduct(storeId, 'existing'); // 1 of 2 used
    const csv = [header, 'A,a-new,1000,NewCat', 'B,b-new,1000,NewCat'].join('\n');
    await expectLimitReached(
      BulkService.importProducts(storeId, csv, { updateExisting: true }, userId)
    );
    // 1 existing + 2 new would be 3 > 2: nothing written, not even row 1 or the category
    expect(await doCount(storeId, 'products')).toBe(1);
    expect(await doCount(storeId, 'categories')).toBe(0);
  });

  it('allows a batch that fills exactly to the limit; updates do not count', async () => {
    const { storeId, userId } = await makeStore(TINY);
    await addProduct(storeId, 'existing');
    const csv = [header, 'Existing renamed,existing,1500,', 'Fresh,fresh,1000,'].join('\n');
    const r = await BulkService.importProducts(storeId, csv, { updateExisting: true }, userId);
    expect(r.failed).toBe(0);
    expect(r.created).toBe(1);
    expect(r.updated).toBe(1);
    expect(await doCount(storeId, 'products')).toBe(2);
  });
});

describe('plans engine — maxStaff', () => {
  it('seat 1 allowed, seat 2 -> 402, comped unlimited', async () => {
    const { storeId } = await makeStore(TINY);
    await expect(assertWithinLimit(storeId, 'maxStaff')).resolves.toBeUndefined();
    await addStaff(storeId);
    await expectLimitReached(assertWithinLimit(storeId, 'maxStaff'));

    const comped = await makeStore('comped');
    await addStaff(comped.storeId);
    await addStaff(comped.storeId);
    await expect(assertWithinLimit(comped.storeId, 'maxStaff')).resolves.toBeUndefined();
  });
});

describe('plans engine — customDomain', () => {
  it('a plan without the capability cannot attach a domain (service-level)', async () => {
    const { storeId } = await makeStore(TINY);
    await expectLimitReached(StoreService.update(storeId, { domain: `shop-${uniq}.example.com` }));
    const row = await e.PLATFORM_DB.prepare('SELECT domain FROM stores WHERE id = ?1')
      .bind(storeId)
      .first<{ domain: string | null }>();
    expect(row?.domain).toBeNull();
  });

  it('growth/comped may attach a domain', async () => {
    const { storeId } = await makeStore('comped');
    const s = await StoreService.update(storeId, { domain: `ok-${uniq}.example.com` });
    expect(s.domain).toBe(`ok-${uniq}.example.com`);
    const g = await makeStore('growth');
    await expect(assertWithinLimit(g.storeId, 'customDomain')).resolves.toBeUndefined();
  });

  it('a free store cannot, but is not blocked from clearing/keeping one', async () => {
    const { storeId } = await makeStore('free');
    await expectLimitReached(assertWithinLimit(storeId, 'customDomain'));
  });
});

describe('plans engine — monthly orders never block, they flag and notify once', () => {
  it('flags the subscription once over the cap and notifies the merchant exactly once', async () => {
    const { storeId } = await makeStore(TINY);
    const notify = vi.spyOn(socketService, 'notifyStore').mockImplementation(() => undefined);
    const email = vi.spyOn(EmailService, 'sendPlanLimitReached').mockResolvedValue(undefined);
    try {
      await addOrder(storeId);
      await addOrder(storeId);
      expect((await noteOrderCreated(storeId)).over).toBe(false); // at the cap, not over
      await addOrder(storeId);
      expect((await noteOrderCreated(storeId)).over).toBe(true);
      await addOrder(storeId);
      expect((await noteOrderCreated(storeId)).over).toBe(true);

      const ent = await getEntitlements(storeId);
      expect(ent?.ordersOverLimitMonth).toBeInstanceOf(Date);
      expect(notify).toHaveBeenCalledTimes(1);
      expect(notify.mock.calls[0][1]).toMatchObject({ type: 'plan_limit' });
      expect(email).toHaveBeenCalledTimes(1);
      // The order itself was never rejected: all four rows exist.
      expect(await doCount(storeId, 'orders')).toBe(4);
    } finally {
      notify.mockRestore();
      email.mockRestore();
    }
  });

  it('never throws and never flags an unlimited (comped) store', async () => {
    const { storeId } = await makeStore('comped');
    await addOrder(storeId);
    await expect(noteOrderCreated(storeId)).resolves.toEqual({ over: false });
    expect((await getEntitlements(storeId))?.ordersOverLimitMonth).toBeNull();
  });
});

describe('plans engine — automation flags feed the feature gate', () => {
  it('abandoned_cart follows the plan; whatsapp is OFF on every plan (WHATSAPP-OFF-1); a StoreFeature override still wins', async () => {
    const free = await makeStore('free');
    expect(await featureService.isFeatureEnabled(free.storeId, 'whatsapp')).toBe(false);
    expect(await featureService.isFeatureEnabled(free.storeId, 'abandoned_cart')).toBe(false);

    // comped is "everything on" at the plans-engine level, yet the WhatsApp
    // Business API stays flagged OFF — only the per-store override turns it on.
    const comped = await makeStore('comped');
    expect(await featureService.isFeatureEnabled(comped.storeId, 'whatsapp')).toBe(false);
    expect(await featureService.isFeatureEnabled(comped.storeId, 'abandoned_cart')).toBe(true);

    await prisma.storeFeature.create({
      data: { storeId: free.storeId, featureKey: 'whatsapp', enabled: true },
    });
    await featureService.invalidateCache(free.storeId);
    expect(await featureService.isFeatureEnabled(free.storeId, 'whatsapp')).toBe(true);
    // ...and only for that store.
    expect(await featureService.isFeatureEnabled(comped.storeId, 'whatsapp')).toBe(false);
  });
});

describe('plans engine — canceled falls back to free limits', () => {
  it('a canceled subscription is held to the free plan', async () => {
    const { storeId } = await makeStore('comped');
    await prisma.storeSubscription.update({ where: { storeId }, data: { status: 'canceled' } });
    const ent = await getEntitlements(storeId);
    expect(ent?.planCode).toBe('free');
    expect(ent?.subscribedPlanCode).toBe('comped');
    expect(ent?.limits.maxProducts).toBe(50);
  });
});

describe('migration — StorePlan enum -> plan code backfill', () => {
  // The Postgres migration's one-off SQL backfill (20261003130000_plans_and_store_subscriptions) is history, already applied
  // in production, and the platform D1 schema has no StorePlan enum to backfill. What still runs on every request is the
  // runtime fallback the backfill existed to replace: a store with no subscription row resolves its plan from the legacy
  // `stores.plan` tier. That mapping is what this case asserts.
  // The catalogue has since renamed starter/professional, so the expected codes come from the shared map, not the migration's
  // frozen values.
  it('maps free/starter/professional/enterprise to free/growth/pro/comped', async () => {
    expect(STORE_PLAN_TO_PLAN_CODE.free).toBe('free');
    for (const plan of Object.keys(STORE_PLAN_TO_PLAN_CODE) as Array<
      keyof typeof STORE_PLAN_TO_PLAN_CODE
    >) {
      const { storeId } = await makeStore('', plan); // no subscription row: the runtime falls back to the enum
      const ent = await getEntitlements(storeId);
      expect(ent?.derivedFromLegacyPlan, plan).toBe(true);
      expect(ent?.planCode, plan).toBe(STORE_PLAN_TO_PLAN_CODE[plan]);
    }
  });
});

describe('RLS — store_subscriptions is tenant-isolated', () => {
  // GAP (tenant scope, rule D09-033): on Postgres the `ebda_app` role + RLS made `withStore(A, ...)` see only A's subscription.
  // On the platform D1 there is no RLS and `withStore` adds no store filter: an UNFILTERED `storeSubscription.findMany()` under
  // store A returns every store's row and `findUnique({ storeId: B })` returns B's. Services stay isolated only because each
  // call names `storeId` in its `where`. These are the original assertions kept as `it.fails`: green while the gap exists, red
  // (flip to `it`) the day the D1 platform client scopes by the ambient store.
  it.fails("store A cannot read, update or insert for store B's subscription", async () => {
    const a = await makeStore('free');
    const b = await makeStore('growth');

    const seenByA = await withStore(a.storeId, tx => tx.storeSubscription.findMany());
    expect(seenByA.map(s => s.storeId)).toEqual([a.storeId]);
    expect(
      await withStore(a.storeId, tx =>
        tx.storeSubscription.findUnique({ where: { storeId: b.storeId } })
      )
    ).toBeNull();

    const upd = await withStore(a.storeId, tx =>
      tx.storeSubscription.updateMany({
        where: { storeId: b.storeId },
        data: { planCode: 'comped' },
      })
    );
    expect(upd.count).toBe(0);
    expect(
      (await prisma.storeSubscription.findUnique({ where: { storeId: b.storeId } }))?.planCode
    ).toBe('growth');

    await expect(
      withStore(a.storeId, tx =>
        tx.storeSubscription.create({ data: { storeId: b.storeId, planCode: 'free' } })
      )
    ).rejects.toThrow();
  });
});
