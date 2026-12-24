import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';

// Register 3903: the sale already books the estimated cost of ALL units, backordered ones too. A delivery that fills a
// backorder therefore books ONLY (actual - estimate) x filled quantity, between 5010 and 1200.
const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
type Answer = { ok: true; json: string } | { ok: false; code: string; status: number };
type Job = { poId: string; clearedBackorders: Array<Record<string, unknown>> };
const val = <T>(a: Answer): T => {
  if (!a.ok) throw new Error(`refused ${a.code}`);
  return decodeRpc<T>(a.json);
};

/** An order of 10 units, all backordered (estimate `estimate`), and a purchase order of 10 at `actual`. */
async function shop(store: string, o: { estimate: number | null; actual: number; paid?: boolean }) {
  const stub = e.STORE_DO.get(e.STORE_DO.idFromName(store));
  const stock = async (name: string, args: object) =>
    (await stub.stockOp(store, name, encodeRpc(args))) as Answer;
  const money = async <T = Record<string, unknown>>(name: string, args: object) =>
    val<T>((await stub.moneyOp(store, name, encodeRpc(args))) as Answer);
  const sql = <T = Record<string, unknown>>(q: string, ...p: unknown[]) =>
    runInDurableObject(stub, (_i, s) => s.storage.sql.exec(q, ...p).toArray() as T[]);
  await stock('setProduct', { productId: 'nope', quantity: 0 }); // binds the store

  await sql(
    `INSERT OR REPLACE INTO store_config (store_id, accounting_enabled) VALUES (?, 1)`,
    store
  );
  for (const [code, type] of [
    ['1000', 'asset'],
    ['1010', 'asset'],
    ['1020', 'asset'],
    ['1200', 'asset'],
    ['2000', 'liability'],
    ['2100', 'liability'],
    ['4000', 'revenue'],
    ['4010', 'revenue'],
    ['5000', 'expense'],
    ['5010', 'expense'],
  ])
    await sql(
      `INSERT INTO accounts (id, store_id, code, name_en, type, is_system) VALUES ('a' || ?, ?, ?, ?, ?, 1)`,
      code,
      store,
      code,
      code,
      type
    );
  await sql(`INSERT INTO suppliers (id, store_id, name) VALUES ('sup1', ?, 'Sup')`, store);
  await sql(
    `INSERT INTO products (id, store_id, name, slug, price, inventory, cost_price, status) VALUES ('p1', ?, 'Widget', 'widget', 1000, -10, ?, 'active')`,
    store,
    o.estimate
  );
  await sql(
    `INSERT INTO orders (id, store_id, order_number, status, payment_status, subtotal, total, shipping_address, billing_address) VALUES ('o1', ?, 'ORD-1', 'confirmed', ?, 10000, 10000, '{}', '{}')`,
    store,
    o.paid === false ? 'unpaid' : 'paid'
  );
  await sql(
    `INSERT INTO order_items (id, order_id, product_id, product_name, quantity, price, total, cost_price) VALUES ('i1', 'o1', 'p1', 'Widget', 10, 1000, 10000, ?)`,
    o.estimate
  );
  await sql(
    `INSERT INTO backorder_lines (id, store_id, order_item_id, product_id, qty) VALUES ('bo1', ?, 'i1', 'p1', 10)`,
    store
  );
  const po = val<{ id: string }>(
    await stock('createPurchaseOrder', {
      supplierId: 'sup1',
      items: [{ productId: 'p1', qty: 10, unitCost: o.actual }],
    })
  );
  const [item] = await sql<{ id: string }>('SELECT id FROM purchase_order_items');

  /** receives `qty` units and returns the job the order event would carry */
  const receive = async (qtyReceived: number): Promise<Job> => ({
    poId: po.id,
    clearedBackorders: val<Job>(
      await stock('receivePurchaseOrder', {
        poId: po.id,
        receipts: [{ poItemId: item.id, qtyReceived }],
      })
    ).clearedBackorders,
  });
  const post = (job: Job) => money('journalPoReceive', job);
  const sale = () => money('journalSale', { orderId: 'o1' });
  /** debit minus credit of one account */
  const balance = async (code: string) =>
    (
      await sql<{ n: number }>(
        `SELECT COALESCE(SUM(debit - credit), 0) AS n FROM journal_lines WHERE account_id = 'a' || ?`,
        code
      )
    )[0].n;
  const books = async () => ({
    cogs: await balance('5000'),
    variance: await balance('5010'),
    inventory: await balance('1200'),
  });
  const entries = async () =>
    (await sql<{ n: number }>('SELECT count(*) AS n FROM journal_entries'))[0].n;
  /** the job as an older build queued it: the cleared lines name no recorded fill */
  const asQueuedBefore = (job: Job): Job => ({
    poId: job.poId,
    clearedBackorders: job.clearedBackorders.map(({ fillId: _fillId, ...rest }) => rest),
  });
  return { sql, money, receive, post, sale, books, entries, asQueuedBefore };
}

describe('books of a backorder filled by two deliveries', () => {
  it('books only the difference per delivery: all units cost what was paid, and a replay adds nothing', async () => {
    const s = await shop('bo-var-dearer', { estimate: 100, actual: 120 });
    await s.sale();
    const jobs = [await s.receive(4), await s.receive(6)];
    for (const job of jobs) await s.post(job);
    expect(await s.books()).toEqual({ cogs: 1000, variance: 200, inventory: 0 });

    const before = await s.entries();
    for (const job of jobs) await s.post(job);
    await s.money('journalRepostMissing', {});
    expect(await s.entries()).toBe(before);
  });

  it('a delivery cheaper than the estimate credits 5010 back to inventory', async () => {
    const s = await shop('bo-var-cheaper', { estimate: 100, actual: 80 });
    await s.sale();
    for (const qty of [4, 6]) await s.post(await s.receive(qty));
    expect(await s.books()).toEqual({ cogs: 1000, variance: -200, inventory: 0 });
  });

  it('a delivery at the estimate books no cost entry at all', async () => {
    const s = await shop('bo-var-same', { estimate: 100, actual: 100 });
    await s.sale();
    for (const qty of [4, 6]) await s.post(await s.receive(qty));
    expect(await s.books()).toEqual({ cogs: 1000, variance: 0, inventory: 0 });
    expect(await s.entries()).toBe(4); // sale, sale cost, two receipts
  });

  it('a unit sold with no cost gets its full cost from the delivery', async () => {
    const s = await shop('bo-var-nocost', { estimate: null, actual: 100 });
    await s.sale();
    for (const qty of [4, 6]) await s.post(await s.receive(qty));
    expect(await s.books()).toEqual({ cogs: 0, variance: 1000, inventory: 0 });
  });

  it('an order paid only after the delivery ends with the same books', async () => {
    const s = await shop('bo-var-late-pay', { estimate: 100, actual: 120, paid: false });
    for (const qty of [4, 6]) await s.post(await s.receive(qty));
    await s.sql(`UPDATE orders SET payment_status = 'paid' WHERE id = 'o1'`);
    await s.sale();
    expect(await s.books()).toEqual({ cogs: 1000, variance: 200, inventory: 0 });
  });

  it('a lost event is recovered by the nightly repost, dated by the delivery', async () => {
    const s = await shop('bo-var-lost', { estimate: 100, actual: 120 });
    await s.sale();
    await s.receive(4);
    await s.receive(6);
    const received = Date.now() - 60_000;
    await s.sql(`UPDATE backorder_fills SET received_at = ?`, received);
    await s.money('journalRepostMissing', {});
    expect(await s.books()).toEqual({ cogs: 1000, variance: 200, inventory: 0 });
    expect(
      await s.sql(
        `SELECT DISTINCT e.posted_at AS at FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id WHERE l.account_id = 'a5010'`
      )
    ).toEqual([{ at: received }]);
  });

  it('an event queued by an older build books the difference once', async () => {
    const s = await shop('bo-var-queued', { estimate: 100, actual: 120 });
    await s.sale();
    const job = await s.receive(4);
    await s.sql('DELETE FROM backorder_fills'); // the older build recorded no fill
    await s.post(s.asQueuedBefore(job));
    await s.post(s.asQueuedBefore(job));
    expect(await s.books()).toEqual({ cogs: 1000, variance: 80, inventory: -600 }); // 6 units still to arrive
  });

  it('a line with an entry of the old kind is never booked again for the same event, and a new delivery still is', async () => {
    const s = await shop('bo-var-old-entry', { estimate: 100, actual: 120 });
    const job = await s.receive(4);
    await s.sql('DELETE FROM backorder_fills');
    await s.sql(
      `INSERT INTO journal_entries (id, store_id, entry_number, posted_at, source, source_id, status, created_at) VALUES ('old', 'bo-var-old-entry', 'JE-OLD', 1, 'purchase_order', 'bo:bo1:cogs', 'posted', 1)`
    );
    await s.post(s.asQueuedBefore(job));
    expect((await s.books()).variance).toBe(0);
    await s.post(await s.receive(6));
    expect((await s.books()).variance).toBe(6 * 20);
    expect((await s.books()).cogs).toBe(0);
  });
});
