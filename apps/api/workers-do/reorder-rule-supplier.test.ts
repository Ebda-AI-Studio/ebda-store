// Register row 437: "Create purchase order" on a reorder suggestion refused with "set the reorder rule's preferred supplier", and
// setting it changed nothing: the draft read only the supplier the scan had stored on the suggestion, never the rule. The real
// service on workerd, the D1 store directory and a real StoreDO per store.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { env, applyD1Migrations, runInDurableObject } from 'cloudflare:test';
import { encodeRpc } from '@ebda-src/repo';
import { createPostgresRemovedClient, runWithRequestDb } from '@ebda/database';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';

// as wrangler.jsonc does for the Worker
vi.mock('@sentry/node', () => import('../src/cf/stubs/sentry-node'));
vi.mock('@sentry/profiling-node', () => import('../src/cf/stubs/sentry-profiling-node'));
vi.mock('../src/lib/inngest/client', () => ({
  inngest: { send: vi.fn(async () => undefined), createFunction: () => ({}) },
}));

vi.mock('../src/services/accounting/gemini-ai.service', () => ({
  callGemini: vi.fn(async () => ({ items: [] })),
}));

import '../src/lib/store-scope-resolver';
import {
  createPoFromSuggestion,
  createPurchaseOrder,
} from '../src/services/accounting/purchase-order.service';
import { runReorderScan } from '../src/services/accounting/reorder-scan.service';

type Row = Record<string, any>;
const e = env as unknown as {
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: DurableObjectNamespace<StoreDO>;
};
const inRequest = <T>(f: () => Promise<T>) =>
  runWithRequestDb(() => createPostgresRemovedClient(() => undefined), f);

beforeAll(async () => {
  setCfBindings(e as unknown as CfBindings);
  await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never);
});

/** A store on its DO: one product, two suppliers ('last' and 'pref' + the store id), no rule, no purchase order. */
async function shop() {
  const store = crypto.randomUUID();
  const stub = e.STORE_DO.get(e.STORE_DO.idFromName(store));
  const q = (sql: string, ...p: unknown[]) =>
    runInDurableObject(stub, (_i, s) => s.storage.sql.exec(sql, ...p).toArray() as Row[]);
  const ts = Date.now() - 1000;
  await e.PLATFORM_DB.prepare(
    "INSERT INTO stores (id, name, slug, owner_id, storage_backend, status, created_at, updated_at) VALUES (?1, 'Shop', ?1, 'owner', 'do', 'active', ?2, ?2)"
  )
    .bind(store, ts)
    .run();
  await stub.stockOp(store, 'setProduct', encodeRpc({ productId: 'nope', quantity: 0 })); // binds the store
  await q(
    "INSERT INTO accounts (id, store_id, code, name_en, type, is_system) VALUES ('a2000', ?, '2000', 'AP', 'liability', 1)",
    store
  );
  const last = `last-${store}`;
  const pref = `pref-${store}`;
  for (const id of [last, pref])
    await q('INSERT INTO suppliers (id, store_id, name) VALUES (?, ?, ?)', id, store, id);
  await q(
    "INSERT INTO products (id, store_id, name, slug, price, inventory, cost_price, status, track_inventory) VALUES ('p1', ?, 'Scarf', 'scarf', 1000, 1, 100, 'active', 1)",
    store
  );
  const variant = (id: string) =>
    q(
      "INSERT INTO product_variants (id, product_id, title, price, inventory, cost_price, is_active) VALUES (?, 'p1', ?, 1000, 1, 150, 1)",
      id,
      id
    );
  const suggest = (o: { variantId?: string; supplierId?: string } = {}) =>
    q(
      "INSERT INTO reorder_suggestions (id, store_id, product_id, variant_id, suggested_qty, velocity_7d, velocity_28d, on_hand, on_order, open_backlog, urgency_days, supplier_id, reasoning_en) VALUES ('s1', ?, 'p1', ?, 10, 1, 1, 1, 0, 0, 3, ?, 'low')",
      store,
      o.variantId ?? null,
      o.supplierId ?? null
    );
  const rule = (supplierId: string | null, o: { variantId?: string; active?: boolean } = {}) =>
    q(
      'INSERT INTO reorder_rules (id, store_id, product_id, variant_id, min_qty, reorder_qty, preferred_supplier_id, is_active) VALUES (?, ?, ?, ?, 5, 10, ?, ?)',
      crypto.randomUUID(),
      store,
      'p1',
      o.variantId ?? null,
      supplierId,
      o.active === false ? 0 : 1
    );
  const accept = (id = 's1') => inRequest(() => createPoFromSuggestion(id, store, 'merchant'));
  const scan = () => inRequest(() => runReorderScan(store));
  const orders = () => q('SELECT supplier_id, status FROM purchase_orders ORDER BY rowid');
  return { store, stub, q, last, pref, variant, suggest, rule, accept, scan, orders };
}

const REFUSED = { statusCode: 400, code: 'SUPPLIER_REQUIRED' };

describe('row 437: the reorder rule’s preferred supplier, set after the scan', () => {
  it('refused without a supplier; after the rule gets one, a draft order goes to that supplier', async () => {
    const s = await shop();
    await s.suggest();
    // the merchant reads this on the card, in their language, and it names the steps that really help
    await expect(s.accept()).rejects.toMatchObject({
      ...REFUSED,
      details: {
        messageEn: expect.stringContaining('choose a preferred supplier'),
        messageAr: expect.stringContaining('المورد المفضّل'),
      },
    });
    expect(await s.orders()).toEqual([]);

    await s.rule(s.pref);
    const po = await s.accept();
    expect(po).toMatchObject({ supplierId: s.pref, status: 'draft' });
    expect(po.items).toMatchObject([{ productId: 'p1', qty: 10, unitCost: 100 }]);
    expect(await s.q("SELECT status, po_id FROM reorder_suggestions WHERE id = 's1'")).toEqual([
      { status: 'accepted', po_id: po.id },
    ]);
  });

  it('a variant takes its own rule’s supplier, else the product rule’s', async () => {
    const own = await shop();
    await own.variant('v1');
    await own.suggest({ variantId: 'v1' });
    await own.rule(own.last);
    await own.rule(own.pref, { variantId: 'v1' });
    expect((await own.accept()).supplierId).toBe(own.pref);

    // the variant's rule names nobody: the product rule's supplier, which is what the refusal tells the merchant to set
    const inherited = await shop();
    await inherited.variant('v1');
    await inherited.suggest({ variantId: 'v1' });
    await inherited.rule(null, { variantId: 'v1' });
    await inherited.rule(inherited.pref);
    expect((await inherited.accept()).supplierId).toBe(inherited.pref);
  });

  it('the rule beats the last purchase order; the supplier shown on the suggestion beats the rule', async () => {
    const s = await shop();
    const earlier = await s.stub.stockOp(
      s.store,
      'createPurchaseOrder',
      encodeRpc({ supplierId: s.last, items: [{ productId: 'p1', qty: 1, unitCost: 100 }] })
    );
    expect(earlier).toMatchObject({ ok: true });
    await s.suggest();
    await s.rule(s.pref);
    expect((await s.accept()).supplierId).toBe(s.pref);

    const shown = await shop();
    await shown.suggest({ supplierId: shown.last });
    await shown.rule(shown.pref);
    expect((await shown.accept()).supplierId).toBe(shown.last);
  });

  it('the scan and the draft pick the same supplier for a variant whose own rule names none', async () => {
    const s = await shop();
    await s.variant('v1');
    await s.rule(null, { variantId: 'v1' });
    await s.rule(s.pref);
    await s.scan();
    const [found] = await s.q(
      "SELECT id, supplier_id FROM reorder_suggestions WHERE variant_id = 'v1' AND status = 'open'"
    );
    expect(found).toMatchObject({ supplier_id: s.pref });
    expect((await s.accept(found!.id as string)).supplierId).toBe(s.pref);
  });

  it('a switched-off rule names nobody', async () => {
    const s = await shop();
    await s.suggest();
    await s.rule(s.pref, { active: false });
    await expect(s.accept()).rejects.toMatchObject(REFUSED);
    expect(await s.orders()).toEqual([]);
  });

  // Removing a supplier leaves the rules, open suggestions and past orders pointing at it.
  const remove = (s: Awaited<ReturnType<typeof shop>>, id: string) =>
    s.q('UPDATE suppliers SET deleted_at = ?, is_active = 0 WHERE id = ?', Date.now(), id);
  const earlierOrder = async (s: Awaited<ReturnType<typeof shop>>, supplierId: string) =>
    expect(
      await s.stub.stockOp(
        s.store,
        'createPurchaseOrder',
        encodeRpc({ supplierId, items: [{ productId: 'p1', qty: 1, unitCost: 100 }] })
      )
    ).toMatchObject({ ok: true });

  it('a removed supplier on the saved rule is passed over: the next one, else refused', async () => {
    const next = await shop();
    await earlierOrder(next, next.last);
    await next.suggest();
    await next.rule(next.pref);
    await remove(next, next.pref);
    expect((await next.accept()).supplierId).toBe(next.last);

    const none = await shop();
    await none.suggest();
    await none.rule(none.pref);
    await remove(none, none.pref);
    await expect(none.accept()).rejects.toMatchObject(REFUSED);
    expect(await none.orders()).toEqual([]);
  });

  it('a removed supplier already on an open suggestion, or on the last order, gets no draft', async () => {
    const s = await shop();
    await earlierOrder(s, s.last);
    await s.suggest({ supplierId: s.pref });
    await remove(s, s.pref);
    await remove(s, s.last);
    await expect(s.accept()).rejects.toMatchObject(REFUSED);
    expect(await s.orders()).toHaveLength(1);
  });

  // The hand-run and the nightly scan are the same `runReorderScan`.
  it('the scan never suggests a removed supplier, from a rule or from the last order', async () => {
    const s = await shop();
    await earlierOrder(s, s.last);
    await s.rule(s.pref);
    await remove(s, s.pref);
    await remove(s, s.last);
    await s.scan();
    expect(await s.q("SELECT supplier_id FROM reorder_suggestions WHERE status = 'open'")).toEqual([
      { supplier_id: null },
    ]);
  });

  it('an order made by hand for a removed supplier is refused', async () => {
    const s = await shop();
    await remove(s, s.pref);
    await expect(
      inRequest(() =>
        createPurchaseOrder({
          storeId: s.store,
          supplierId: s.pref,
          items: [{ productId: 'p1', qty: 1, unitCost: 100 }],
        })
      )
    ).rejects.toMatchObject({ statusCode: 404, code: 'SUPPLIER_NOT_FOUND' });
    expect(await s.orders()).toEqual([]);
  });

  it('two stores with the same product id: one store’s rule never supplies the other', async () => {
    const a = await shop();
    const b = await shop();
    await a.suggest();
    await b.suggest();
    await b.rule(b.pref);
    await expect(a.accept()).rejects.toMatchObject(REFUSED);
    expect((await b.accept()).supplierId).toBe(b.pref);
    expect(await a.orders()).toEqual([]);
  });
});
