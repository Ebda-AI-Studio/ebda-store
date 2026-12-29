import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
// these cases run a deletion: the legal hold (LEGAL-STOP-1223) is lifted here; legal-stop.test.ts proves the hold
vi.mock('../src/config/store-deletion-hold', () => ({ storeDeletionHeld: () => false }));
import { env, applyD1Migrations, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import { DEFAULT_PLAN_SEEDS } from '@ebda/shared';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';
import '../src/services/platform/router';
import '../src/lib/store-scope-resolver';
// the P1 alerts of the erasure are captured (Telegram is not configured here): their titles and bodies are asserted
const alerts = vi.hoisted(() => ({ sent: [] as Array<{ title: string; body: string }> }));
vi.mock('../src/services/alerts.service', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  sendAlert: async (o: { title: string; body: string }) => {
    alerts.sent.push(o);
    return 'sent';
  },
}));
import { config } from '../src/config';
import { redis } from '../src/services/redis.service';
import { configureIdentityClient } from '../src/lib/identity-client';
import { productionDeletionDeps } from '../src/services/store-deletion.wiring';
import { closeNonCustomerAccount } from '../src/services/account-closure.service';
import { closureDeps } from '../src/services/account-closure.wiring';
import { noteAdminSuspension } from '../src/services/store-suspender';
import {
  cancelStoreDeletion,
  executeStoreDeletion,
  previewStoreDeletion,
  scheduleStoreDeletion,
  type DeletionDeps,
} from '../src/services/store-deletion.service';

// Owner store deletion on workerd with the REAL wiring (Ruling STORE-LIFECYCLE-1, DEL-FLAG-1 and the #772 rescue): the real
// StoreService, a real StoreDO, the real platform D1 and R2 (MEDIA_BUCKET), through StoreService.delete and its erasure. Only the edges that
// leave the process are stood in for (the inngest event, the owner e-mail and notice), and the audit is captured so the actions can be asserted.
// The HTTP half (recent sign-in, owner only, the flag guard) is workers-test/store-deletion-owner-d1.test.ts.
const e = env as unknown as {
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: DurableObjectNamespace<StoreDO>;
  STORE_BACKUPS: R2Bucket;
  CI_BUCKET: R2Bucket;
  MEDIA_BUCKET: R2Bucket;
};
const DAY = 86_400_000;
let erasureFlag = 'true';
// While set, the media bucket refuses every call: the media step of the erasure fails (after the delete has committed).
let failMedia = false;
const brokenBucket = {
  list: async () => {
    throw new Error('r2 down');
  },
  delete: async () => {
    throw new Error('r2 down');
  },
};
const bindings = () =>
  new Proxy(e as unknown as CfBindings, {
    get: (t, k) =>
      k === 'PDPL_CF_ERASURE_ENABLED'
        ? erasureFlag
        : k === 'MEDIA_BUCKET' && failMedia
          ? brokenBucket
          : (t as any)[k],
  });
const stubFor = (name: string) => e.STORE_DO.get(e.STORE_DO.idFromName(name));
type Answer = { ok: true; json: string } | { ok: false; code: string; status: number };
const op = async (stub: ReturnType<typeof stubFor>, store: string, name: string, args: object) =>
  (await stub.moneyOp(store, name, encodeRpc(args))) as Answer;
const val = (a: Answer) => {
  if (!a.ok) throw new Error(`refused ${a.code}`);
  return decodeRpc<any>(a.json);
};

const run = (sql: string, ...p: unknown[]) =>
  e.PLATFORM_DB.prepare(sql)
    .bind(...p)
    .run();
const one = async <T>(sql: string, ...p: unknown[]) =>
  (await e.PLATFORM_DB.prepare(sql)
    .bind(...p)
    .first()) as T;
const notices: string[] = [];
const audits: Array<{ action: string; userId: string; storeId: string }> = [];
let clock = Date.now();
const deps = (): DeletionDeps => ({
  ...productionDeletionDeps(),
  now: () => clock,
  emit: async () => undefined,
  notifyOwner: async (kind: string) => void notices.push(kind),
  ownerEmail: async () => null,
  audit: async a => void audits.push({ action: a.action, userId: a.userId, storeId: a.storeId }),
});
const actions = (storeId: string) => audits.filter(a => a.storeId === storeId).map(a => a.action);

const privateLeft = async (prefix: string) =>
  (await e.STORE_BACKUPS.list({ prefix })).objects.length;
const failMessage = (list: string, storeId: string) =>
  redis.getClient()!.lpush(list, JSON.stringify({ id: crypto.randomUUID(), storeId }));
const failedOf = async (list: string, storeId: string) =>
  (await redis.getClient()!.lrange(list, 0, -1)).filter(
    raw => (JSON.parse(raw) as { storeId: string }).storeId === storeId
  ).length;

let seq = 0;
/** A live DO store owned by `owner`, with 3 delivered paid orders carrying a buyer, an ETA receipt and the owner's staff row. */
async function liveStore(owner: string, opts: { subscription?: string; orders?: number } = {}) {
  const id = crypto.randomUUID(); // store ids are UUIDs (the scope resolver refuses anything else)
  ++seq;
  await e.PLATFORM_DB.prepare(
    "INSERT INTO stores (id, name, slug, owner_id, storage_backend) VALUES (?1, 'Shop', ?1, ?2, 'do')"
  )
    .bind(id, owner)
    .run();
  if (opts.subscription)
    await e.PLATFORM_DB.prepare(
      "INSERT INTO store_subscriptions (id, store_id, plan_code, status) VALUES (?1, ?2, 'growth', ?3)"
    )
      .bind(crypto.randomUUID(), id, opts.subscription)
      .run();
  const stub = stubFor(id);
  await op(stub, id, 'cancel', { orderId: 'nope' });
  await runInDurableObject(stub, (_i, s) => {
    s.storage.sql.exec(
      `INSERT INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Shop', ?, ?)`,
      id,
      id,
      owner
    );
    s.storage.sql.exec(
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES ('p1', ?, 'Widget', 'widget', 1000, 500, 'active')`,
      id
    );
    s.storage.sql.exec(
      `INSERT INTO eta_receipts (id, store_id, order_id, kind, status, environment, document) VALUES ('eta1', ?, 'o', 'sale', 'accepted', 'prod', '{"signed":"payload"}')`,
      id
    );
  });
  const orders: string[] = [];
  for (let i = 0; i < (opts.orders ?? 3); i++)
    orders.push(
      val(
        await op(stub, id, 'createOrder', {
          lines: [{ productId: 'p1', quantity: 1 }],
          shippingAddress: { name: 'Mona Adel', phone: `0100000000${i + 1}` },
        })
      ).orderId
    );
  await runInDurableObject(stub, (_i, s) => {
    for (const o of orders)
      s.storage.sql.exec(
        `UPDATE orders SET status = 'delivered', payment_status = 'paid' WHERE id = ?`,
        o
      );
  });
  return { id, stub, orders };
}
const request = async (id: string) => (await deps().loadStore(id))?.deletionRequest ?? null;
const directory = (id: string) =>
  e.PLATFORM_DB.prepare('SELECT deleted_at FROM stores WHERE id = ?1')
    .bind(id)
    .first<{ deleted_at: number | null }>();
async function scheduled(owner: string, storeId: string) {
  const p = await previewStoreDeletion({ storeId, userId: owner }, deps());
  if (!p.ok) throw new Error(`preview refused: ${p.reasons.map(r => r.code)}`);
  return scheduleStoreDeletion(
    { storeId, userId: owner, confirmToken: p.confirmToken, typedSlug: p.slug },
    deps()
  );
}

beforeAll(async () => {
  setCfBindings(bindings());
  // the single-use claim of a token stands on a process-local set when there is no Redis and NODE_ENV is "test" (its documented seam)
  await redis.connect(); // as the Worker entry does: the erasure clears the store's failed mails and texts there
  process.env.NODE_ENV = 'test';
  // the confirm token is an HMAC derived from ENCRYPTION_KEY (config reads it at import, before this file can set the env)
  (config as { encryptionKey: string }).encryptionKey =
    'workers-do-encryption-key-0123456789abcdef';
  // The identity service is the one thing this lane does not run: the store record resolves its owner through it. A stand-in that
  // knows every user as an active store admin (the service's own `configureIdentityClient` test seam).
  configureIdentityClient({
    getAccountState: async id => ({
      id,
      email: `${id}@exit-test.invalid`,
      emailVerified: true,
      mfaEnabled: false,
      mfaEnrolledAt: null,
      status: 'active',
      role: 'store_admin',
      firstName: 'Owner',
      lastName: id,
      phone: null,
      language: 'en',
    }),
    deleteStoreClients: async () => ({ clients: 0 }),
    eraseUser: async () => ({ erased: true, remaining: 0 }),
  });
  await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never);
  process.env.STORE_CREATE_ON_DO = '1';
  for (const p of DEFAULT_PLAN_SEEDS)
    await e.PLATFORM_DB.prepare(
      'INSERT OR IGNORE INTO plans (id, code, name_en, name_ar, feature_tier, limits, price_monthly_minor, price_yearly_minor) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)'
    )
      .bind(
        `plan-${p.code}`,
        p.code,
        p.nameEn,
        p.nameAr,
        p.featureTier,
        JSON.stringify(p.limits),
        p.priceMonthlyMinor,
        p.priceYearlyMinor
      )
      .run();
  for (const f of ['billing', 'access', 'platform', 'payments'])
    await e.PLATFORM_DB.prepare(
      'INSERT OR REPLACE INTO system_settings (id, key, value) VALUES (?1, ?2, \'{"at":1}\')'
    )
      .bind(`m-${f}`, `platform_cutover.${f}`)
      .run();
});
beforeEach(() => {
  erasureFlag = 'true';
  failMedia = false;
  clock = Date.now();
  notices.length = 0;
  alerts.sent.length = 0;
  setCfBindings(bindings());
});

describe('owner store deletion: schedule, token, cancel, transfer (real wiring)', () => {
  it('the typed slug and the single-use token: a wrong slug is refused and does NOT spend the token; the right one schedules a pending request 14 days out; a replay of the token is refused', async () => {
    const { id } = await liveStore('owner-a');
    const p = await previewStoreDeletion({ storeId: id, userId: 'owner-a' }, deps());
    if (!p.ok) throw new Error(p.reasons.map(r => r.code).join());
    await expect(
      scheduleStoreDeletion(
        { storeId: id, userId: 'owner-a', confirmToken: p.confirmToken, typedSlug: 'wrong-slug' },
        deps()
      )
    ).rejects.toMatchObject({ statusCode: 400, code: 'SLUG_MISMATCH' });
    expect(await request(id)).toBeNull(); // nothing was written
    const r = await scheduleStoreDeletion(
      { storeId: id, userId: 'owner-a', confirmToken: p.confirmToken, typedSlug: p.slug },
      deps()
    );
    expect(r.state).toBe('pending');
    expect(Date.parse(r.executeAfter) - clock).toBeGreaterThanOrEqual(14 * DAY - 5_000);
    expect(actions(id)).toContain('STORE_DELETION_SCHEDULED');
    // the same token again, after cancelling the request: the token is single use
    await cancelStoreDeletion({ storeId: id, userId: 'owner-a' }, deps());
    await expect(
      scheduleStoreDeletion(
        { storeId: id, userId: 'owner-a', confirmToken: p.confirmToken, typedSlug: p.slug },
        deps()
      )
    ).rejects.toMatchObject({ statusCode: 400, code: 'CONFIRM_TOKEN_INVALID' });
    expect(await request(id)).toMatchObject({ state: 'cancelled' });
  });

  it('OWNER ONLY at the service: a user who is not the owner is refused on preview, schedule and cancel', async () => {
    const { id } = await liveStore('owner-b');
    await expect(
      previewStoreDeletion({ storeId: id, userId: 'someone-else' }, deps())
    ).rejects.toMatchObject({ statusCode: 403, code: 'OWNER_ONLY' });
    await scheduled('owner-b', id);
    await expect(
      cancelStoreDeletion({ storeId: id, userId: 'someone-else' }, deps())
    ).rejects.toMatchObject({ statusCode: 403, code: 'OWNER_ONLY' });
    expect(await request(id)).toMatchObject({ state: 'pending' });
  });

  it("CANCEL: the owner cancels a pending request, and a super_admin can cancel another store's pending request (audited with the role)", async () => {
    const a = await liveStore('owner-c');
    await scheduled('owner-c', a.id);
    const byOwner = await cancelStoreDeletion({ storeId: a.id, userId: 'owner-c' }, deps());
    expect(byOwner.state).toBe('cancelled');
    const b = await liveStore('owner-d');
    await scheduled('owner-d', b.id);
    const byAdmin = await cancelStoreDeletion(
      { storeId: b.id, userId: 'platform-admin', role: 'super_admin' },
      deps()
    );
    expect(byAdmin.state).toBe('cancelled');
    expect(actions(b.id).some(x => /CANCEL/i.test(x))).toBe(true);
    expect((await directory(a.id))!.deleted_at).toBeNull();
    expect((await directory(b.id))!.deleted_at).toBeNull();
  });

  it('an OWNERSHIP TRANSFER during the 14 days VOIDS the request: the job finds a different owner, deletes nothing and records owner_changed', async () => {
    const { id } = await liveStore('owner-e');
    const r = await scheduled('owner-e', id);
    // the owner of record lives in the directory row AND the DO's profile: a transfer moves both
    await e.PLATFORM_DB.prepare("UPDATE stores SET owner_id = 'new-owner' WHERE id = ?1")
      .bind(id)
      .run();
    await runInDurableObject(stubFor(id), (_i, s) =>
      s.storage.sql.exec("UPDATE store_profile SET owner_id = 'new-owner'")
    );
    clock = Date.parse(r.executeAfter) + 1_000;
    const out = await executeStoreDeletion({ storeId: id, requestId: r.id }, deps());
    expect(out.outcome).toBe('voided');
    expect((await directory(id))!.deleted_at).toBeNull();
    expect(await request(id)).toMatchObject({ state: 'cancelled', voidedReason: 'owner_changed' });
    expect(actions(id)).toContain('STORE_DELETION_VOIDED_OWNER_CHANGED');
  });
});

describe('owner store deletion: the guards (real wiring)', () => {
  it('GUARD billed subscription: preview names STORE_HAS_BILLED_SUBSCRIPTION and writes nothing', async () => {
    const { id } = await liveStore('owner-f', { subscription: 'active' });
    const p = await previewStoreDeletion({ storeId: id, userId: 'owner-f' }, deps());
    expect(p.ok).toBe(false);
    if (!p.ok) expect(p.reasons.map(r => r.code)).toContain('STORE_HAS_BILLED_SUBSCRIPTION');
    expect(await request(id)).toBeNull();
  });

  it("GUARD billing parent with siblings: the owner's billing (main) store cannot be deleted while other stores exist", async () => {
    const owner = 'owner-g';
    const parent = await liveStore(owner, { subscription: 'canceled' });
    await liveStore(owner, { subscription: 'canceled' }); // a sibling created later
    const p = await previewStoreDeletion({ storeId: parent.id, userId: owner }, deps());
    expect(p.ok).toBe(false);
    if (!p.ok) expect(p.reasons.map(r => r.code)).toContain('STORE_IS_BILLING_PARENT');
  });

  it('GUARD erasure flag (DEL-FLAG-1): a Durable-Object store is refused ERASURE_NOT_ENABLED at preview while the flag is not "true", and allowed when it is', async () => {
    const { id } = await liveStore('owner-h');
    erasureFlag = 'false';
    const off = await previewStoreDeletion({ storeId: id, userId: 'owner-h' }, deps());
    expect(off.ok).toBe(false);
    if (!off.ok) expect(off.reasons.map(r => r.code)).toContain('ERASURE_NOT_ENABLED');
    erasureFlag = 'true';
    expect((await previewStoreDeletion({ storeId: id, userId: 'owner-h' }, deps())).ok).toBe(true);
  });

  it('GUARD money in flight (a Durable-Object store reads it at EXECUTION): a paid order not yet delivered BLOCKS the run, the request stays pending with the reason, the store is untouched', async () => {
    const { id, stub } = await liveStore('owner-i');
    const r = await scheduled('owner-i', id);
    const inFlight = val(
      await op(stub, id, 'createOrder', {
        lines: [{ productId: 'p1', quantity: 1 }],
        shippingAddress: { name: 'Sara', phone: '01000000099' },
      })
    ).orderId;
    await runInDurableObject(stub, (_i, s) =>
      s.storage.sql.exec(`UPDATE orders SET payment_status = 'paid' WHERE id = ?`, inFlight)
    );
    clock = Date.parse(r.executeAfter) + 1_000;
    const out = await executeStoreDeletion({ storeId: id, requestId: r.id }, deps());
    expect(out.outcome).toBe('blocked');
    if (out.outcome === 'blocked')
      expect(out.reasons.map(x => x.code)).toContain('STORE_HAS_MONEY_IN_FLIGHT');
    expect((await directory(id))!.deleted_at).toBeNull();
    expect(await request(id)).toMatchObject({ state: 'pending' });
    expect(actions(id)).toContain('STORE_DELETION_BLOCKED');
  });
});

describe('closing the account while a store is owned (ACCOUNT-CLOSE-2, real reads of D1 and the StoreDO)', () => {
  const login = vi.fn(async () => ({ status: 'done' }) as never);
  const close = (userId: string) =>
    closeNonCustomerAccount(
      { userId, requestId: `close:${userId}` },
      {
        ...closureDeps({ ip: '', headers: {} } as never),
        loginSurfaces: () => [],
        run: login,
        now: () => clock,
      }
    );
  const buyers = (stub: ReturnType<typeof stubFor>) =>
    runInDurableObject(stub, (_i, s) =>
      s.storage.sql
        .exec("SELECT count(*) AS n FROM orders WHERE shipping_address LIKE '%Mona Adel%'")
        .one()
    ).then(r => r.n);
  beforeEach(() => login.mockClear());

  it('two shops without a paid plan: refused, both still open with their customer data, the login untouched', async () => {
    const a = await liveStore('owner-close-2');
    const b = await liveStore('owner-close-2');
    await expect(close('owner-close-2')).rejects.toMatchObject({
      statusCode: 409,
      code: 'OWNER_STILL_OWNS_STORES',
      details: {
        stores: expect.arrayContaining([
          { id: a.id, name: 'Shop', standing: 'open' },
          { id: b.id, name: 'Shop', standing: 'open' },
        ]),
      },
    });
    for (const s of [a, b]) {
      expect((await directory(s.id))!.deleted_at).toBeNull();
      expect(await buyers(s.stub)).toBe(3);
    }
    expect(login).not.toHaveBeenCalled();
  });

  it('a shop in its 14 days still blocks, with its date; once it is deleted the account closes', async () => {
    const { id } = await liveStore('owner-close-wait');
    const r = await scheduled('owner-close-wait', id);
    await expect(close('owner-close-wait')).rejects.toMatchObject({
      code: 'OWNER_STILL_OWNS_STORES',
      details: { stores: [{ id, standing: 'scheduled', deletedOn: r.executeAfter.slice(0, 10) }] },
    });
    expect(login).not.toHaveBeenCalled();
    clock = Date.parse(r.executeAfter) + 1_000;
    expect((await executeStoreDeletion({ storeId: id, requestId: r.id }, deps())).outcome).toBe(
      'executed'
    );
    expect((await close('owner-close-wait')).status).toBe('erased');
    expect(login).toHaveBeenCalledTimes(1);
  });

  /** The status on both records, as the real writers leave it; `reason` only for a billing pause. */
  const suspend = async (s: Awaited<ReturnType<typeof liveStore>>, reason: string | null) => {
    await run(
      "UPDATE stores SET status = 'suspended', billing_suspended_reason = ?2, billing_suspended_at = ?3 WHERE id = ?1",
      s.id,
      reason,
      reason ? Date.now() - DAY : null
    );
    await runInDurableObject(s.stub, (_i, st) => {
      st.storage.sql.exec("UPDATE store_profile SET status = 'suspended'");
    });
  };
  const preview = (userId: string, storeId: string) =>
    previewStoreDeletion({ storeId, userId }, deps());

  it.each([['unpaid'], ['over_store_limit']])(
    'a store paused over billing (%s): its owner may ask for the deletion and take it back',
    async reason => {
      const owner = `owner-paused-${reason}`;
      const s = await liveStore(owner);
      await suspend(s, reason);
      await scheduled(owner, s.id);
      expect((await request(s.id))?.state).toBe('pending');
      await cancelStoreDeletion({ storeId: s.id, userId: owner }, deps());
      expect((await request(s.id))?.state).toBe('cancelled');
    }
  );

  it('a store we suspended is HELD for our approval, also on top of a billing pause; the normal store beside it is not', async () => {
    const owner = 'owner-suspended';
    const normal = await liveStore(owner, { orders: 1 });
    const ours = await liveStore(owner);
    // Ruling ACCOUNT-CLOSE-2: the owner may always ask; what the preview says is whether the request will wait for us.
    const held = async (id: string) => {
      const p = await preview(owner, id);
      return p.ok ? p.heldByPlatform : 'refused';
    };
    await suspend(ours, null);
    expect(await held(ours.id)).toBe(true);
    // the normal store beside it is not held by us (its preview may still refuse for another reason: money in flight, the flag)
    expect(await held(normal.id)).not.toBe(true);
    await expect(close(owner)).rejects.toMatchObject({
      details: {
        stores: expect.arrayContaining([
          { id: normal.id, name: 'Shop', standing: 'open' },
          { id: ours.id, name: 'Shop', standing: 'suspended' },
        ]),
      },
    });
    // billing paused it yesterday: theirs, not ours, so a request runs on its date; then an admin suspends it too
    // (the billing reason stays on the row): ours, so it is held
    await suspend(ours, 'unpaid');
    expect(await held(ours.id)).not.toBe(true);
    await noteAdminSuspension({
      id: ours.id,
      status: 'suspended',
      billingSuspendedReason: 'unpaid',
      billingSuspendedAt: Date.now() - DAY,
    });
    expect(await held(ours.id)).toBe(true);
    expect(await buyers(ours.stub)).toBe(3);
    expect(login).not.toHaveBeenCalled();
  });

  it('a store we suspend during its 14 days is not deleted when they end', async () => {
    const s = await liveStore('owner-late-hold');
    const r = await scheduled('owner-late-hold', s.id);
    await suspend(s, null);
    clock = Date.parse(r.executeAfter) + 1_000;
    expect((await executeStoreDeletion({ storeId: s.id, requestId: r.id }, deps())).outcome).toBe(
      'blocked'
    );
    expect((await directory(s.id))!.deleted_at).toBeNull();
    expect(await buyers(s.stub)).toBe(3);
  });

  it('a staff member who owns no store closes at once', async () => {
    expect((await close('staff-close')).status).toBe('erased');
    expect(login).toHaveBeenCalledTimes(1);
  });
});

describe('owner store deletion: execution and the erasure scope (real StoreService.delete)', () => {
  it('EXECUTE: the store is retired, the media prefix is EMPTY, people are anonymised and deleted, the fiscal / ETA / payment rows are KEPT', async () => {
    const { id, stub, orders } = await liveStore('owner-j', { subscription: 'canceled' });
    // platform rows that identify people or payment instruments: a staff member and the saved card reference
    await run(
      "INSERT INTO store_staff (id, store_id, user_id) VALUES (?1, ?2, 'staff-user-1')",
      crypto.randomUUID(),
      id
    );
    await run(
      "UPDATE store_subscriptions SET provider_customer_id = 'cus_123', payment_method_last4 = '4242' WHERE store_id = ?1",
      id
    );
    // the store's R2 media: product images and a logo under stores/<id>/
    for (const k of ['products/a.png', 'products/b.png', 'logo.png'])
      await e.MEDIA_BUCKET.put(`stores/${id}/${k}`, new Uint8Array([1, 2, 3]));
    await e.MEDIA_BUCKET.put(`stores/${id}x/keep.png`, new Uint8Array([9])); // a different store whose id merely starts the same
    // the store's customer-intelligence objects (per-order outcomes) and another store's
    await e.CI_BUCKET.put(`outcomes/v1/store=${id}/part-0.ndjson`, new Uint8Array([1]));
    await e.CI_BUCKET.put(`outcomes/v1/store=${id}x/part-0.ndjson`, new Uint8Array([2]));
    const countObjects = async (prefix: string) =>
      (await e.MEDIA_BUCKET.list({ prefix })).objects.length;
    expect(await countObjects(`stores/${id}/`)).toBe(3);
    const before = await runInDurableObject(stub, (_i, s) => ({
      orders: Number(
        (s.storage.sql.exec('SELECT count(*) AS n FROM orders').toArray()[0] as any).n
      ),
      eta: Number(
        (s.storage.sql.exec('SELECT count(*) AS n FROM eta_receipts').toArray()[0] as any).n
      ),
      totals: s.storage.sql.exec('SELECT id, total FROM orders ORDER BY id').toArray(),
    }));
    // its private files (a transfer receipt, a tax paper), the look-alike store's, and a tree of the same bucket that must survive
    for (const k of [
      `stores/${id}/instapay/r.png`,
      `stores/${id}/tax/card.pdf`,
      `stores/${id}x/keep.pdf`,
      `store-do-backups/${id}/keep.ndjson`,
    ])
      await e.STORE_BACKUPS.put(k, new Uint8Array([1]));
    // a failed mail to one of its shoppers, and another store's
    await failMessage('email:failed', id);
    await failMessage('sms:failed', id);
    await failMessage('email:failed', `${id}x`);
    const r = await scheduled('owner-j', id);
    clock = Date.parse(r.executeAfter) + 1_000;
    const out = await executeStoreDeletion({ storeId: id, requestId: r.id }, deps());
    expect(out.outcome).toBe('executed');
    expect((await directory(id))!.deleted_at).not.toBeNull();
    // media: the prefix is empty, and the look-alike store is untouched
    expect(await countObjects(`stores/${id}/`)).toBe(0);
    expect(await countObjects(`stores/${id}x/`)).toBe(1);
    expect(await privateLeft(`stores/${id}/`)).toBe(0);
    expect(await privateLeft(`stores/${id}x/`)).toBe(1);
    expect(await privateLeft(`store-do-backups/${id}/`)).toBe(1);
    expect(await failedOf('email:failed', id)).toBe(0);
    expect(await failedOf('sms:failed', id)).toBe(0);
    expect(await failedOf('email:failed', `${id}x`)).toBe(1);
    // customer intelligence: the store's objects are gone, the look-alike store's are untouched
    const ciObjects = async (prefix: string) => (await e.CI_BUCKET.list({ prefix })).objects.length;
    expect(await ciObjects(`outcomes/v1/store=${id}/`)).toBe(0);
    expect(await ciObjects(`outcomes/v1/store=${id}x/`)).toBe(1);
    // the StoreDO: money, orders and the signed ETA document stay; the buyer's identity does not
    const after = await runInDurableObject(stub, (_i, s) => ({
      orders: Number(
        (s.storage.sql.exec('SELECT count(*) AS n FROM orders').toArray()[0] as any).n
      ),
      eta: Number(
        (s.storage.sql.exec('SELECT count(*) AS n FROM eta_receipts').toArray()[0] as any).n
      ),
      totals: s.storage.sql.exec('SELECT id, total FROM orders ORDER BY id').toArray(),
      identities: Number(
        (
          s.storage.sql
            .exec("SELECT count(*) AS n FROM orders WHERE shipping_address LIKE '%Mona Adel%'")
            .toArray()[0] as any
        ).n
      ),
    }));
    expect(after.orders).toBe(before.orders);
    expect(after.eta).toBe(before.eta);
    expect(after.totals).toEqual(before.totals); // the integer-piaster totals are untouched
    expect(after.identities).toBe(0); // the buyer's name is gone from every order
    expect(orders.length).toBe(3);
    expect(actions(id)).toContain('STORE_DELETED_BY_OWNER');
    // the platform D1: the people and the payment instrument go; the subscription row (a financial record) stays
    const staff = await e.PLATFORM_DB.prepare(
      'SELECT COUNT(*) AS n FROM store_staff WHERE store_id = ?1'
    )
      .bind(id)
      .first<{ n: number }>();
    expect(staff!.n).toBe(0);
    const sub = await e.PLATFORM_DB.prepare(
      'SELECT provider_customer_id AS c, payment_method_last4 AS l FROM store_subscriptions WHERE store_id = ?1'
    )
      .bind(id)
      .first<{ c: string | null; l: string | null }>();
    expect(sub).toEqual({ c: null, l: null });
  });
});

describe('owner store deletion: a half erasure never reports done (durable marker, resume)', () => {
  const putMedia = async (id: string) => {
    for (const k of ['products/a.png', 'logo.png'])
      await e.MEDIA_BUCKET.put(`stores/${id}/${k}`, new Uint8Array([1, 2, 3]));
  };
  const mediaLeft = async (id: string) =>
    (await e.MEDIA_BUCKET.list({ prefix: `stores/${id}/` })).objects.length;
  const marker = (id: string) => deps().erasure.read(id);

  it('a FAILING erasure step after the delete committed: the job FAILS (never executed), no "deleted" notice, no audit row, a P1 naming the job; the retry RESUMES and finishes everything, then a further run is only "done"', async () => {
    const { id } = await liveStore('owner-k');
    await putMedia(id);
    const r = await scheduled('owner-k', id);
    clock = Date.parse(r.executeAfter) + 1_000;
    failMedia = true; // the media step cannot finish
    setCfBindings(bindings());
    await expect(
      executeStoreDeletion({ storeId: id, requestId: r.id }, deps())
    ).rejects.toMatchObject({
      name: 'StoreErasureIncompleteError',
    });
    // the delete DID commit (the store is retired) but nothing says "done": no audit, no e-mail, a pending marker, a P1
    expect((await directory(id))!.deleted_at).not.toBeNull();
    expect(actions(id)).not.toContain('STORE_DELETED_BY_OWNER');
    // what the dead process never reached: a private file and a failed text are still there, and only the resumed run can remove them
    await e.STORE_BACKUPS.put(`stores/${id}/instapay/r.png`, new Uint8Array([1]));
    await failMessage('sms:failed', id);
    expect(await privateLeft(`stores/${id}/`)).toBe(1); // the file the dead process never reached
    expect(await failedOf('sms:failed', id)).toBe(1); // and the text it never reached
    expect(notices).not.toContain('executed');
    expect(await marker(id)).toMatchObject({ requestId: r.id, state: 'pending' });
    expect(alerts.sent.map(a => a.title)).toContain('Deleted store still holds personal data');
    expect(alerts.sent.map(a => a.body).join()).toMatch(/re-run the store-deletion job/);
    // the job retries with the bucket back: the store is gone, the marker pending, so the erasure RESUMES
    failMedia = false;
    setCfBindings(bindings());
    expect(await mediaLeft(id)).toBe(2);
    const retry = await executeStoreDeletion({ storeId: id, requestId: r.id }, deps());
    expect(retry.outcome).toBe('executed');
    expect(await mediaLeft(id)).toBe(0);
    // the resumed run finishes what the dead one left behind
    expect(await privateLeft(`stores/${id}/`)).toBe(0);
    expect(await failedOf('sms:failed', id)).toBe(0);
    expect(actions(id).filter(a => a === 'STORE_DELETED_BY_OWNER')).toHaveLength(1);
    expect(notices.filter(n => n === 'executed')).toHaveLength(1);
    expect(await marker(id)).toMatchObject({ state: 'complete' });
    // only a SEALED marker is "done": a third run changes nothing
    expect((await executeStoreDeletion({ storeId: id, requestId: r.id }, deps())).outcome).toBe(
      'done'
    );
    expect(actions(id).filter(a => a === 'STORE_DELETED_BY_OWNER')).toHaveLength(1);
    expect(notices.filter(n => n === 'executed')).toHaveLength(1);
  });

  it('a CRASH after the delete committed (the process dies before the marker is sealed): the retry finds the store gone WITH its pending marker, re-runs the idempotent steps, writes the audit row once and tells the owner once', async () => {
    const { id } = await liveStore('owner-l');
    await run('UPDATE stores SET domain = ?2 WHERE id = ?1', id, `${id}.example.test`);
    await putMedia(id);
    const r = await scheduled('owner-l', id);
    clock = Date.parse(r.executeAfter) + 1_000;
    // the first run got as far as the marker and the committed delete (its erasure ran), then the process died
    await deps().erasure.begin({
      storeId: id,
      requestId: r.id,
      requestedBy: 'owner-l',
      storeName: 'Shop',
      slug: id,
    });
    // the marker carries the store's domain (captured at `begin`; the DO store's domain lives outside this directory column, so set it)
    await run(
      "UPDATE system_settings SET value = json_set(value, '$.domain', ?2) WHERE key = ?1",
      `store.deletion.erasure.${id}`,
      `${id}.example.test`
    );
    await deps().deleteStore(id, 'owner-l', r.id);
    expect((await directory(id))!.deleted_at).not.toBeNull();
    expect(await marker(id)).toMatchObject({ state: 'pending' });
    expect(actions(id)).not.toContain('STORE_DELETED_BY_OWNER');
    // the retry: a RESUMED run evicts the store's cached lookups too (slug and domain), as an idempotent erasure step
    const evicted = vi.spyOn(redis, 'delete');
    const retry = await executeStoreDeletion({ storeId: id, requestId: r.id }, deps());
    const keys = evicted.mock.calls.map(c => String(c[0]));
    evicted.mockRestore();
    expect(keys).toContain(`store:slug:${id}`);
    expect(keys).toContain(`store:domain:${id}.example.test`);
    expect(retry.outcome).toBe('executed');
    expect(actions(id).filter(a => a === 'STORE_DELETED_BY_OWNER')).toHaveLength(1);
    expect(notices.filter(n => n === 'executed')).toHaveLength(1);
    expect(await marker(id)).toMatchObject({ state: 'complete' });
    expect(await mediaLeft(id)).toBe(0);
  });

  it('a deletion sealed before the steps after the seal were noted: one repeat writes the real audit row and tells the owner, a second does nothing', async () => {
    const id = crypto.randomUUID();
    const requestId = crypto.randomUUID();
    const sealedAt = new Date(Date.now() - 86_400_000).toISOString();
    await run(
      "INSERT OR REPLACE INTO system_settings (id, key, value) VALUES ('m-audit', 'platform_cutover.audit', '{\"at\":1}')"
    ); // store-less audit rows live in D1, as in production
    await run(
      "INSERT INTO system_settings (id, key, value, category) VALUES (?1, ?2, ?3, 'store-deletion')",
      crypto.randomUUID(),
      `store.deletion.erasure.${id}`,
      JSON.stringify({
        storeId: id,
        requestId,
        requestedBy: 'owner-tail',
        storeName: 'Shop',
        slug: id,
        wasOnDo: true,
        state: 'complete',
        at: sealedAt,
      })
    );
    notices.length = 0;
    // the REAL audit writer: the row it leaves is the row the next run has to find
    const real = () => ({
      ...deps(),
      now: () => Date.now(),
      audit: productionDeletionDeps().audit,
    });
    const rows = () =>
      e.PLATFORM_DB.prepare(
        "SELECT actor_id, created_at FROM platform_audit_log WHERE action = 'STORE_DELETED_BY_OWNER' AND target_id = ?1"
      )
        .bind(id)
        .all();
    for (let i = 0; i < 2; i++) {
      expect((await executeStoreDeletion({ storeId: id, requestId }, real())).outcome).toBe('done');
      expect((await rows()).results).toEqual([
        { actor_id: 'owner-tail', created_at: Date.parse(sealedAt) },
      ]);
      expect(notices).toEqual(['executed']);
    }
    // the same marker without its notes, now that the record is there: found by the real query, so nothing is sent again
    await run(
      "UPDATE system_settings SET value = json_remove(value, '$.tail') WHERE key = ?1",
      `store.deletion.erasure.${id}`
    );
    await executeStoreDeletion({ storeId: id, requestId }, real());
    expect((await rows()).results).toHaveLength(1);
    expect(notices).toEqual(['executed']);
  });

  it('a store that did NOT live on its Durable Object gets the platform erasure too (staff, API keys, card reference, payer fields): a resumed run clears them', async () => {
    const id = crypto.randomUUID();
    await run(
      "INSERT INTO stores (id, name, slug, owner_id, storage_backend) VALUES (?1, 'Legacy', ?1, 'owner-m', 'pg')",
      id
    );
    await run(
      "INSERT INTO store_staff (id, store_id, user_id) VALUES (?1, ?2, 'staff-m')",
      crypto.randomUUID(),
      id
    );
    await run(
      "INSERT INTO store_subscriptions (id, store_id, plan_code, status, provider_customer_id, payment_method_last4) VALUES (?1, ?2, 'growth', 'canceled', 'cus_9', '4242')",
      crypto.randomUUID(),
      id
    );
    const claimId = crypto.randomUUID();
    await run(
      "INSERT INTO manual_payment_claims (id, store_id, plan_code, billing_interval, amount_minor, method, payment_reference, payer_reference, status, created_at) VALUES (?1, ?2, 'growth', 'monthly', 5000, 'instapay', 'EBD-1', '123456789012', 'confirmed', ?3)",
      claimId,
      id,
      Date.now()
    );
    await run(
      "INSERT INTO instapay_receipts (id, store_id, kind, claim_id, storage_key, mime_type, size_bytes, sha256, payer_name, payer_mobile, status) VALUES (?1, ?2, 'subscription', ?3, 'k', 'image/png', 10, ?4, 'Mona Adel', '01000000001', 'approved')",
      crypto.randomUUID(),
      id,
      claimId,
      crypto.randomUUID().replace(/-/g, '') + crypto.randomUUID().replace(/-/g, '')
    );
    // the marker (written before the delete), then the delete commits (the directory row is retired) and the process dies
    // (`begin` itself refuses a `pg` store on a Worker: 410 STORE_STORAGE_REMOVED, the Worker has no Postgres; so the marker a pre-removal
    // run would have written is seeded the way `begin` writes it)
    await run(
      "INSERT OR REPLACE INTO system_settings (id, key, value, category, is_public) VALUES (?1, ?2, ?3, 'store-deletion', 0)",
      `marker-${id}`,
      `store.deletion.erasure.${id}`,
      JSON.stringify({
        storeId: id,
        requestId: 'req-legacy',
        requestedBy: 'owner-m',
        storeName: 'Legacy',
        slug: id,
        domain: null,
        wasOnDo: false,
        state: 'pending',
        at: new Date().toISOString(),
      })
    );
    expect(await marker(id)).toMatchObject({ wasOnDo: false, state: 'pending' });
    await run('UPDATE stores SET deleted_at = ?2 WHERE id = ?1', id, Date.now());
    const retry = await executeStoreDeletion({ storeId: id, requestId: 'req-legacy' }, deps());
    expect(retry.outcome).toBe('executed');
    expect(alerts.sent.map(a => a.title)).not.toContain('Deleted store still holds personal data');
    const count = async (sql: string) => (await one<{ n: number }>(sql, id)).n;
    expect(await count('SELECT COUNT(*) AS n FROM store_staff WHERE store_id = ?1')).toBe(0);
    expect(
      await count(
        'SELECT COUNT(*) AS n FROM store_subscriptions WHERE store_id = ?1 AND (provider_customer_id IS NOT NULL OR payment_method_last4 IS NOT NULL)'
      )
    ).toBe(0);
    expect(
      await count(
        "SELECT COUNT(*) AS n FROM manual_payment_claims WHERE store_id = ?1 AND payer_reference = '123456789012'"
      )
    ).toBe(0);
    expect(
      await count(
        'SELECT COUNT(*) AS n FROM instapay_receipts WHERE store_id = ?1 AND (payer_name IS NOT NULL OR payer_mobile IS NOT NULL)'
      )
    ).toBe(0);
    // the money rows stay
    expect(await count('SELECT COUNT(*) AS n FROM manual_payment_claims WHERE store_id = ?1')).toBe(
      1
    );
    expect(await marker(id)).toMatchObject({ state: 'complete' });
  });

  it('a "gone" store with NO marker for this request (or another request\'s marker) is just gone: nothing is resumed or announced', async () => {
    const out = await executeStoreDeletion(
      { storeId: crypto.randomUUID(), requestId: crypto.randomUUID() },
      deps()
    );
    expect(out.outcome).toBe('gone');
    expect(notices).toEqual([]);
  });
});
