import { afterEach, describe, expect, it, vi } from 'vitest';
import { env, applyD1Migrations, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import { createPostgresRemovedClient, runWithRequestDb } from '@ebda/database';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';
// The plan feature and the alert sender are mocked (Redis/Postgres/Telegram wiring); the accounting switch is the REAL one in the
// StoreDO config, and the unreadable case is a REAL failing config read (no spy on the read path).
const gates = vi.hoisted(() => ({ plan: true }));
vi.mock('../src/services/feature.service', () => ({
  featureService: { isFeatureEnabled: vi.fn(async () => gates.plan) },
}));
const alerts = vi.hoisted(() => ({ sent: [] as Array<Record<string, unknown>> }));
vi.mock('../src/services/alerts.service', () => ({
  sendAlert: vi.fn(async (o: Record<string, unknown>) => {
    alerts.sent.push(o);
    return { sent: false };
  }),
}));

import '../src/lib/store-scope-resolver'; // installs the real D1 store directory, as the Worker does
import {
  runRefundJournalRepair,
  MANUAL_RETURN_METHODS,
} from '../src/lib/accounting/refund-journal-repair';
import {
  MANUAL_RETURN_METHODS as REPO_MANUAL_RETURN_METHODS,
  recordClampedRefundJournal,
  takeMoneyAlerts,
} from '../../../packages/repo/src/do/refundable';

// Refunds recorded BEFORE the LIKE fix have the sale + COGS entries and no refund entry. The repair books them through the refund
// job's own money ops, idempotent per refund key. Real workerd + real StoreDO, uuid store / order ids (the length that broke prod).
const e = env as unknown as {
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: DurableObjectNamespace<StoreDO>;
};
const STORE = '5d1c0e5a-7b1e-4c52-9a53-0a1b2c3d4e5f';
const ORD_ALL = '085246e3-1111-4aaa-8bbb-000000000001'; // every line returned (shipping kept)
const ORD_PART = '0a7c91d2-2222-4aaa-8bbb-000000000002'; // one of two units returned
const ORD_BAD = '0b8d02e3-3333-4aaa-8bbb-000000000003'; // a return with NO LINES on a partly-returned order: routed amount-only
const ORD_GRACE = '0c9e13f4-4444-4aaa-8bbb-000000000004'; // a return finished a minute ago (inside the grace window)
const ORD_FULL = '0dae2405-5555-4aaa-8bbb-000000000005'; // no shipping: the refund equals what was paid => whole-order reversal
const stub = e.STORE_DO.get(e.STORE_DO.idFromName(STORE));
type Answer = { ok: true; json: string } | { ok: false; code: string; status: number };
const op = async (name: string, args: object, key?: string) =>
  (await stub.moneyOp(STORE, name, encodeRpc(args), key)) as Answer;
const val = <T = any>(a: Answer): T => {
  if (!a.ok) throw new Error(`refused ${a.code}`);
  return decodeRpc<T>(a.json);
};
const sql = <T>(q: string, ...a: unknown[]) =>
  runInDurableObject(stub, (_i, s) => s.storage.sql.exec(q, ...a).toArray() as T[]);
const run = <T>(f: () => Promise<T>) =>
  runWithRequestDb(() => createPostgresRemovedClient(() => undefined), f);
const now = Date.now();
const refundEntries = async () =>
  (
    await sql<{ n: number }>(
      `SELECT COUNT(*) AS n FROM journal_entries WHERE source_id LIKE '%:partial:%'`
    )
  )[0]!.n;
const refundDebit = async (orderId: string) =>
  (
    await sql<{ n: number }>(
      `SELECT COALESCE(SUM(l.debit), 0) AS n FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
        WHERE substr(e.source_id, 1, ?) = ? AND e.source_id NOT LIKE '%:cogs' AND e.status = 'posted'`,
      orderId.length + 9,
      `${orderId}:partial:`
    )
  )[0]!.n;

async function seedOrder(orderId: string, n: number, shipping = 6000) {
  await sql(
    `INSERT INTO orders (id, store_id, customer_id, order_number, status, payment_status, subtotal, discount, tax, shipping, total, wallet_amount, shipping_address, billing_address, delivered_at, updated_at, created_at)
     VALUES (?, ?, 'cust', ?, 'delivered', 'paid', 10000, 0, 0, ?, ?, 0, '{}', '{}', ?, ?, ?)`,
    orderId,
    STORE,
    `ORD-${n}`,
    shipping,
    10000 + shipping,
    now - 1000,
    now - 1000,
    now - 5000
  );
  await sql(
    `INSERT INTO order_items (id, order_id, product_id, product_name, quantity, price, total, cost_price) VALUES (?, ?, 'p1', 'Tee', 2, 5000, 10000, 2000)`,
    `item-${n}`,
    orderId
  );
  await sql(
    `INSERT INTO payments (id, order_id, provider, status, amount, created_at, updated_at) VALUES (?, ?, 'cod', 'completed', ?, ?, ?)`,
    `pay-${n}`,
    orderId,
    10000 + shipping,
    now,
    now
  );
  expect(val(await op('journalSale', { orderId })).posted).toBe(true);
}
/** A completed cash return finished long enough ago, with its refund journal NEVER posted (the pre-fix state). */
async function completedReturn(orderId: string, n: number, qty: number): Promise<string> {
  const returnId = val(
    await op('returnCreate', {
      orderId,
      customerId: 'cust',
      type: 'return',
      reason: 'wrong size',
      items: [{ orderItemId: `item-${n}`, productId: 'p1', productName: 'Tee', quantity: qty }],
    })
  ).returnId as string;
  val(await op('returnStatus', { returnId, status: 'approved', userId: 'u1' }));
  val(await op('returnStatus', { returnId, status: 'received', userId: 'u1' }));
  val(await op('returnClaim', { returnId, refundMethod: 'cash' }));
  val(await op('returnFinish', { returnId, refundMethod: 'cash', userId: 'u1' }));
  return returnId;
}
const repair = (dryRun: boolean) => run(() => runRefundJournalRepair({ dryRun, storeId: STORE }));

describe('refund journal repair (workerd + StoreDO, uuid ids)', () => {
  // Safety net for the shared StoreDO: whatever a test throws halfway, the accounting switch, the plan gate and the config table
  // are restored, so one failure cannot cascade into the tests after it.
  afterEach(async () => {
    gates.plan = true;
    const tables = await sql<{ name: string }>(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('store_config', 'store_config_away')`
    );
    if (
      tables.some(t => t.name === 'store_config_away') &&
      !tables.some(t => t.name === 'store_config')
    )
      await sql(`ALTER TABLE store_config_away RENAME TO store_config`);
    if (tables.some(t => t.name === 'store_config' || t.name === 'store_config_away'))
      await sql(`UPDATE store_config SET accounting_enabled = 1 WHERE store_id = ?`, STORE);
  });

  it('the repair’s local manual-method list equals the repo’s (drift fails here)', () => {
    expect([...MANUAL_RETURN_METHODS]).toEqual([...REPO_MANUAL_RETURN_METHODS]);
  });

  let rAll = '';
  let rPart = '';
  let rBad = '';

  it('fixture: sale + COGS posted, completed cash returns, NO refund entries', async () => {
    setCfBindings(e as unknown as CfBindings);
    await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never);
    await e.PLATFORM_DB.prepare(
      "INSERT INTO stores (id, name, slug, owner_id, storage_backend, status, created_at, updated_at) VALUES (?1, 'rr', 'rr', 'owner', 'do', 'active', ?2, ?2)"
    )
      .bind(STORE, now)
      .run();
    await stub.seed({
      store: { id: STORE, slug: 'rr', name: 'rr', currency: 'EGP', createdAt: now, updatedAt: now },
      products: [],
    });
    await sql(
      `INSERT OR IGNORE INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Shop', 'rr', 'owner')`,
      STORE
    );
    await sql(
      `INSERT OR REPLACE INTO store_config (store_id, accounting_enabled) VALUES (?, 1)`,
      STORE
    );
    await sql(
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status, cost_price) VALUES ('p1', ?, 'Tee', 'tee', 5000, 30, 'active', 2000)`,
      STORE
    );
    await sql(
      `INSERT INTO customers (id, store_id, first_name, last_name, user_id) VALUES ('crm-cust', ?, 'A', 'B', 'cust')`,
      STORE
    );
    for (const [c, t] of [
      ['1020', 'asset'],
      ['1200', 'asset'],
      ['2100', 'liability'],
      ['2150', 'liability'],
      ['4000', 'revenue'],
      ['4010', 'revenue'],
      ['4090', 'revenue'],
      ['5000', 'expense'],
    ])
      await sql(
        `INSERT INTO accounts (id, store_id, code, name_en, type, is_system) VALUES ('a' || ?, ?, ?, ?, ?, 1)`,
        c,
        STORE,
        c,
        c,
        t
      );
    await seedOrder(ORD_ALL, 1);
    await seedOrder(ORD_PART, 2);
    await seedOrder(ORD_BAD, 3);
    rAll = await completedReturn(ORD_ALL, 1, 2);
    rPart = await completedReturn(ORD_PART, 2, 1);
    rBad = await completedReturn(ORD_BAD, 3, 1);
    // ORD_BAD: its return has no lines, so the item-level op has nothing to route: it must go through the amount-only op
    await sql(`DELETE FROM return_items WHERE return_id = ?`, rBad);
    await sql(`UPDATE returns SET updated_at = ?`, now - 7_200_000); // past the detector's grace
    expect(await refundEntries()).toBe(0);
  });

  it('dry run lists the three candidates and writes nothing', async () => {
    const r = await repair(true);
    expect(r.totals).toMatchObject({ candidates: 3, repaired: 0, errors: 0 });
    expect(r.stores[0]!.keys.sort()).toEqual(
      [
        `${ORD_ALL}:partial:${rAll}`,
        `${ORD_PART}:partial:${rPart}`,
        `${ORD_BAD}:partial:${rBad}`,
      ].sort()
    );
    // found-money 3321: the trial reports the route the real run takes (the whole-order reversal for ORD_ALL, the amount-only
    // routing for ORD_BAD) as reasons; the keys stay the per-return keys the merchant's flag counts (main's BOOKS 3213 test)
    expect(r.totals.byReason).toMatchObject({ whole_order_reversal: 1, routed_amount_only: 1 });
    expect(await refundEntries()).toBe(0);
  });

  it('apply books each refund with its own amount; a return with no lines is ROUTED amount-only, never skipped', async () => {
    const r = await repair(false);
    expect(r.totals.candidates).toBe(3);
    expect(r.totals.repaired).toBe(3);
    expect(r.totals.unresolved + r.totals.errors).toBe(0);
    expect(r.totals.byReason.routed_amount_only).toBe(1);
    expect(await refundDebit(ORD_ALL)).toBe(10000);
    expect(await refundDebit(ORD_PART)).toBe(5000);
    expect(await refundDebit(ORD_BAD)).toBe(5000);
    expect(
      (await sql<{ n: number }>(`SELECT SUM(debit) - SUM(credit) AS n FROM journal_lines`))[0]!.n
    ).toBe(0);
  });

  it('run twice posts once: a rerun finds nothing to repair and writes nothing new', async () => {
    const before = await refundEntries();
    const r = await repair(false);
    expect(r.totals.repaired).toBe(0);
    expect(r.totals.candidates).toBe(0);
    expect(await refundEntries()).toBe(before);
    expect(await refundDebit(ORD_ALL)).toBe(10000);
    expect(await refundDebit(ORD_PART)).toBe(5000);
  });

  it('gates: a store with accounting off, or without the accounting.basic plan, is skipped and counted by reason', async () => {
    const before = await refundEntries();
    try {
      await sql(`UPDATE store_config SET accounting_enabled = 0 WHERE store_id = ?`, STORE);
      const r = await repair(true);
      expect(r.stores[0]!.storeSkipped).toBe('accounting_off');
      expect(r.totals).toMatchObject({ candidates: 0, scanned: 0 });
      expect(r.totals.byReason.store_accounting_off).toBe(1);
    } finally {
      await sql(`UPDATE store_config SET accounting_enabled = 1 WHERE store_id = ?`, STORE);
    }
    try {
      gates.plan = false;
      const r = await repair(true);
      expect(r.stores[0]!.storeSkipped).toBe('plan_gate');
      expect(r.totals.byReason.store_plan_gate).toBe(1);
    } finally {
      gates.plan = true;
    }
    expect(await refundEntries()).toBe(before);
  });

  it('fail closed: a store whose accounting setting cannot be read is skipped, alerted and never posted (dry run and real run)', async () => {
    const before = await refundEntries();
    alerts.sent.length = 0;
    try {
      // a REAL unreadable setting: the store's config table is out of reach, so the DO's config read throws
      await sql(`ALTER TABLE store_config RENAME TO store_config_away`);
      for (const dry of [true, false]) {
        const r = await repair(dry);
        expect(r.stores[0]!.storeSkipped).toBe('setting_unreadable');
        expect(r.totals.byReason.store_setting_unreadable).toBe(1);
        expect(r.totals).toMatchObject({ candidates: 0, scanned: 0, repaired: 0 });
      }
    } finally {
      await sql(`ALTER TABLE store_config_away RENAME TO store_config`);
    }
    expect(await refundEntries()).toBe(before);
    expect(alerts.sent).toHaveLength(2);
    expect(alerts.sent[0]).toMatchObject({
      level: 'p1',
      source: 'accounting.refund-journal-repair.setting_unreadable',
      context: { storeId: STORE },
    });
    // other stores / the readable path are unaffected once the read works again
    const ok = await repair(true);
    expect(ok.stores[0]!.storeSkipped).toBeNull();
  });

  it('an unknown, deleted or non-DO storeId is a 404, never an empty 200', async () => {
    const unknown = '9f9f9f9f-0000-4000-8000-000000000001';
    await expect(runRefundJournalRepair({ dryRun: true, storeId: unknown })).rejects.toMatchObject({
      statusCode: 404,
    });
    for (const [id, extra] of [
      ['9f9f9f9f-0000-4000-8000-000000000002', ', deleted_at'],
      ['9f9f9f9f-0000-4000-8000-000000000003', ''],
    ] as const) {
      const pg = extra === '';
      await e.PLATFORM_DB.prepare(
        `INSERT INTO stores (id, name, slug, owner_id, storage_backend, status, created_at, updated_at${extra}) VALUES (?1, 'x', ?1, 'owner', ?3, 'active', ?2, ?2${extra ? ', ?2' : ''})`
      )
        .bind(id, now, pg ? 'pg' : 'do')
        .run();
      await expect(runRefundJournalRepair({ dryRun: true, storeId: id })).rejects.toMatchObject({
        statusCode: 404,
      });
    }
  });

  it('a real run must name one store: dryRun false without storeId is a 400; a fleet dry run is allowed', async () => {
    await expect(runRefundJournalRepair({ dryRun: false })).rejects.toMatchObject({
      statusCode: 400,
    });
    const r = await runRefundJournalRepair({ dryRun: true });
    expect(r.totals.storesVisited).toBeGreaterThanOrEqual(1);
  });

  it('grace window: a return finished inside the last hour is not touched', async () => {
    await seedOrder(ORD_GRACE, 4);
    await completedReturn(ORD_GRACE, 4, 1); // updated_at = now
    const r = await repair(true);
    expect(r.totals.candidates).toBe(0); // everything old is already repaired; the fresh one is inside the grace
    expect(r.stores[0]!.keys.some(k => k.startsWith(ORD_GRACE))).toBe(false);
    await sql(`UPDATE returns SET updated_at = ?`, now - 7_200_000);
    const r2 = await repair(true);
    expect(r2.stores[0]!.keys.some(k => k.startsWith(ORD_GRACE))).toBe(true);
  });

  it('every line returned for the whole total: the return gets its own entry, the books net to zero, nothing is unresolved', async () => {
    await seedOrder(ORD_FULL, 5, 0);
    await completedReturn(ORD_FULL, 5, 2);
    await sql(`UPDATE returns SET updated_at = ?`, now - 7_200_000);
    const r = await repair(false);
    expect(r.totals.byReason.unresolved_after_repair ?? 0).toBe(0);
    expect(r.totals.errors).toBe(0);
    const own = await sql<{ n: number }>(
      `SELECT COUNT(*) AS n FROM journal_entries e JOIN returns r ON e.source_id = r.order_id || ':partial:' || r.id WHERE r.order_id = ? AND e.status = 'posted'`,
      ORD_FULL
    );
    expect(own[0]!.n).toBe(1);
    // sale + refund (and cost + cost reversal) cancel out on every account
    const open = await sql<{ code: string }>(
      `SELECT a.code AS code FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id JOIN accounts a ON a.id = l.account_id
        WHERE e.source = 'order' AND substr(e.source_id, 1, 36) = ? GROUP BY a.code HAVING SUM(l.debit - l.credit) <> 0`,
      ORD_FULL
    );
    expect(open).toEqual([]);
  });
  it('dry run and real run count the SAME returns: every unit back lists each unbooked return, whatever its method (BOOKS 3213)', async () => {
    const ORD_TWO = '0ebf3516-6666-4aaa-8bbb-000000000006';
    await seedOrder(ORD_TWO, 6);
    // two returns of one unit each: every unit is back; the second was paid back as store credit, not cash
    const a = await completedReturn(ORD_TWO, 6, 1);
    const b = await completedReturn(ORD_TWO, 6, 1);
    await sql(`UPDATE returns SET refund_method = 'store_credit' WHERE id = ?`, b);
    await sql(`UPDATE returns SET updated_at = ?`, now - 7_200_000);
    const dry = await repair(true);
    expect(dry.stores[0]!.keys.sort()).toEqual(
      [`${ORD_TWO}:partial:${a}`, `${ORD_TWO}:partial:${b}`].sort()
    );
    expect(dry.totals.candidates).toBe(2);
    // the merchant's flag (the read-only DO op, through the real wiring) counts the SAME set the repair lists: a broken wiring
    // that answers 0, or a different set, fails here
    const flag = val<{ returns: number; sample: string[] }>(await op('booksRefundNotBooked', {}));
    expect(flag.returns).toBe(dry.totals.candidates);
    expect([...flag.sample].sort()).toEqual(dry.stores[0]!.keys.sort());
    const real = await repair(false);
    expect(val<{ returns: number }>(await op('booksRefundNotBooked', {})).returns).toBe(0);
    expect(real.totals.candidates).toBe(dry.totals.candidates);
    expect(real.stores[0]!.keys.sort()).toEqual(dry.stores[0]!.keys.sort());
    // what the real run wrote is exactly what the trial listed
    const entries = await sql<{ source_id: string }>(
      `SELECT source_id FROM journal_entries WHERE substr(source_id, 1, 45) = ? AND source_id NOT LIKE '%:cogs' AND status = 'posted'`,
      `${ORD_TWO}:partial:`
    );
    expect(entries.map(e => e.source_id).sort()).toEqual(dry.stores[0]!.keys.sort());
    // a partly-returned order: a store-credit return is listed AND booked (register row 3466: a 3,200 store-credit return sat without
    // an entry), as a liability on 2160 (store credit owed), never as cash. The merchant's cash flag (a different set) stays 0.
    const ORD_ONE = '0fc04627-7777-4aaa-8bbb-000000000007';
    await seedOrder(ORD_ONE, 7);
    const c = await completedReturn(ORD_ONE, 7, 1);
    await sql(`UPDATE returns SET refund_method = 'store_credit' WHERE id = ?`, c);
    await sql(`UPDATE returns SET updated_at = ?`, now - 7_200_000);
    const dry2 = await repair(true);
    expect(dry2.stores[0]!.keys).toContain(`${ORD_ONE}:partial:${c}`);
    expect(dry2.totals.byReason.not_manual_partial_return ?? 0).toBe(0);
    expect(val<{ returns: number }>(await op('booksRefundNotBooked', {})).returns).toBe(0);
    const real2 = await repair(false);
    expect(real2.totals.repaired).toBeGreaterThanOrEqual(1);
    const storeCreditLine = await sql<{ credit: number }>(
      `SELECT l.credit AS credit FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id JOIN accounts a ON a.id = l.account_id
        WHERE e.source = 'order' AND e.source_id = ? AND e.status = 'posted' AND a.code = '2160'`,
      `${ORD_ONE}:partial:${c}`
    );
    expect(storeCreditLine.reduce((n, r) => n + Number(r.credit), 0)).toBeGreaterThan(0);
    // a rerun posts nothing twice
    expect((await repair(false)).totals.candidates).toBe(0);
  });
  it('a clamped refund is recorded and alerted ONCE per refund, not again on every re-run (rule 19: record, clamp, alert)', async () => {
    const clamp = (source: string, wanted = 700, posted = 0) =>
      runInDurableObject(stub, i => {
        const db = (i as unknown as { sync: Parameters<typeof recordClampedRefundJournal>[0] })
          .sync;
        takeMoneyAlerts();
        recordClampedRefundJournal(db, {
          storeId: STORE,
          orderId: ORD_ALL,
          wanted,
          posted,
          source,
          now,
        });
        return takeMoneyAlerts();
      });
    const events = async (source: string) =>
      (
        await sql<{ n: number }>(
          `SELECT COUNT(*) AS n FROM payment_events WHERE event_type = 'refund_reconcile_review'
            AND json_extract(details, '$.source') = ?`,
          source
        )
      )[0]!.n;
    expect(await clamp('return:dedupe-one')).toHaveLength(1);
    expect(await events('return:dedupe-one')).toBe(1);
    // the journal-repair re-run reaches the same refund again: nothing new is written and nobody is paged again
    expect(await clamp('return:dedupe-one')).toHaveLength(0);
    expect(await clamp('return:dedupe-one', 700, 100)).toHaveLength(0);
    expect(await events('return:dedupe-one')).toBe(1);
    // a different refund on the same order is its own record and its own alert
    expect(await clamp('amount_only:dedupe-two')).toHaveLength(1);
    expect(await events('amount_only:dedupe-two')).toBe(1);
    // nothing short, nothing recorded
    expect(await clamp('return:dedupe-none', 500, 500)).toHaveLength(0);
    expect(await events('return:dedupe-none')).toBe(0);
  });
});
