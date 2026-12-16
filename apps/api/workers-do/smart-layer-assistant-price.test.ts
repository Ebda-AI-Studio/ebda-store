import { beforeAll, describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { doSyncSql, runSmartLayerOp } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { ensurePlatformIndex } from './platform-index';

// applyAssistantPrice on the REAL StoreDO SQLite (store#1434): an assistant PRICE change is one atomic step: read the live price and the merchant
// reference, judge, and either refuse or write the product price AND the journal row together with the DO's own clock. Overlapping calls
// serialize in the DO, so none is judged against a stale picture.
const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
beforeAll(ensurePlatformIndex);
let n = 0;
const stub = () => e.STORE_DO.get(e.STORE_DO.idFromName(`sl-price-${++n}`));
type S = ReturnType<typeof stub>;
const op = <T>(s: S, name: string, args: unknown[]): Promise<T> =>
  runInDurableObject(
    s,
    (_i, state) =>
      JSON.parse(
        JSON.stringify(runSmartLayerOp(doSyncSql(state.storage as never), name, args) ?? null)
      ) as T
  );
const sql = <T>(s: S, q: string, ...p: unknown[]): Promise<T[]> =>
  runInDurableObject(s, (_i, state) => state.storage.sql.exec(q, ...p).toArray() as T[]);

const seed = async (s: S, price = 10000, more: Record<string, string | number> = {}) => {
  await op(s, 'listApplied', ['s1', 'u1', 0, 1]); // binds the DO and creates the journal tables
  const cols = Object.keys(more);
  await sql(
    s,
    `INSERT INTO products (id, store_id, name, slug, price, inventory, status${cols.map(c => `, ${c}`).join('')}) VALUES ('p1', 's1', 'Mug', 'mug', ?, 5, 'active'${cols.map(() => ', ?').join('')})`,
    price,
    ...cols.map(c => more[c])
  );
};
const priceOf = async (s: S) =>
  (await sql<{ price: number }>(s, "SELECT price FROM products WHERE id = 'p1'"))[0].price;
const journal = (s: S) =>
  sql<{ id: string; applied_at: number; json: string }>(
    s,
    'SELECT id, applied_at, json FROM sl_applied ORDER BY applied_at, id'
  );

let rid = 0;
const cut = (s: S, price: number, changes: Record<string, unknown> = { price }) =>
  op<any>(s, 'applyAssistantPrice', [
    {
      storeId: 's1',
      productId: 'p1',
      changes,
      priceDropPercent: 20,
      windowMs: 24 * 3_600_000,
      row: {
        id: `chg-${++rid}`,
        storeId: 's1',
        previewId: '',
        userId: 'u1',
        tool: 'mcp:admin_update_product',
        agent: { keyId: 'k1', tool: 'admin_update_product', label: 'Mug', reasons: [] },
      },
    },
  ]);

describe('applyAssistantPrice', () => {
  it('a cut inside the limit writes the price and the journal row together, with the DO clock', async () => {
    const s = stub();
    await seed(s);
    const before = Date.now();
    const a = await cut(s, 8500);
    expect(a.status).toBe('applied');
    expect(a.fields.price).toEqual({ before: 10000, after: 8500 });
    expect(a.appliedAt).toBeGreaterThanOrEqual(before);
    expect(await priceOf(s)).toBe(8500);
    const [row] = await journal(s);
    const j = JSON.parse(row.json);
    expect(row.applied_at).toBe(a.appliedAt);
    expect(j.agent.productId).toBe('p1');
    expect(j.agent.state).toBe('done');
    expect(j.agent.guard).toEqual({ price: 8500 });
    expect(j.inverse.args).toEqual({
      kind: 'product_fields',
      productId: 'p1',
      restore: { price: 10000 },
    });
  });

  it('a cut past the limit changes nothing and says it needs approval', async () => {
    const s = stub();
    await seed(s);
    const r = await cut(s, 7900);
    expect(r).toMatchObject({ status: 'needs_approval', reasons: ['price_drop'] });
    expect(await priceOf(s)).toBe(10000);
    expect(await journal(s)).toHaveLength(0);
    expect((await cut(s, 0)).reasons).toEqual(expect.arrayContaining(['price_zero']));
  });

  it("stepped cuts are judged against the same reference; the merchant's own edit moves it", async () => {
    const s = stub();
    await seed(s);
    expect((await cut(s, 9000)).status).toBe('applied');
    expect((await cut(s, 8200)).status).toBe('applied');
    expect((await cut(s, 7900)).status).toBe('needs_approval'); // 21 percent from the start price
    await sql(s, "UPDATE products SET price = 20000 WHERE id = 'p1'"); // the merchant raises it by hand
    expect((await cut(s, 17000)).status).toBe('applied'); // 15 percent from 20000
    expect((await cut(s, 15000)).status).toBe('needs_approval'); // 25 percent from 20000
    expect(await priceOf(s)).toBe(17000);
  });

  it('two concurrent cuts that together pass the limit: one applies, the other needs approval, the price is the applied one', async () => {
    const s = stub();
    await seed(s);
    // 8200 and 7600 each start from 10000; the lower one is past the limit however the two interleave
    const [a, b] = await Promise.all([cut(s, 8200), cut(s, 7600)]);
    expect([a.status, b.status].sort()).toEqual(['applied', 'needs_approval']);
    const applied = a.status === 'applied' ? a : b;
    const waiting = a.status === 'applied' ? b : a;
    expect(waiting.reasons).toEqual(['price_drop']);
    expect(await priceOf(s)).toBe(applied.fields.price.after);
    expect(await journal(s)).toHaveLength(1);
  });

  it('many overlapping cuts: the journal is one unbroken chain and the price is the last applied', async () => {
    const s = stub();
    await seed(s);
    const targets = [9500, 9000, 8500, 8200, 7900, 7600, 8100];
    const all = await Promise.all(targets.map(t => cut(s, t)));
    const rows = (await journal(s)).map(
      r => JSON.parse(r.json).agent.fields.price as { before: number; after: number }
    );
    expect(rows).toHaveLength(all.filter(r => r.status === 'applied').length);
    for (let i = 1; i < rows.length; i++) expect(rows[i].before).toBe(rows[i - 1].after); // no cut judged against a stale price
    expect(await priceOf(s)).toBe(rows.at(-1)!.after);
    // nothing below 80 percent of the start price was written
    for (const r of rows) expect(r.after).toBeGreaterThanOrEqual(8000);
    expect(all.filter(r => r.status === 'needs_approval').length).toBe(
      targets.filter(t => t < 8000).length
    );
  });

  it('a product the step cannot judge alone goes to the merchant; a missing one is not_found', async () => {
    const s = stub();
    await seed(s, 10000, { has_variants: 1 }); // a gold-rate product is the same refusal (the DB itself bars an assistant write to one)
    expect(await cut(s, 9900)).toMatchObject({
      status: 'needs_approval',
      reasons: ['price_special'],
    });
    expect(await priceOf(s)).toBe(10000);
    const t = stub();
    await seed(t);
    await sql(t, "DELETE FROM products WHERE id = 'p1'");
    expect((await cut(t, 9000)).status).toBe('not_found');
  });

  it('a fixed discount above the new price is refused', async () => {
    const s = stub();
    await seed(s, 10000, { discount_type: 'fixed', discount_value: 9000 });
    expect(await cut(s, 8500)).toMatchObject({ status: 'invalid', code: 'INVALID_DISCOUNT' });
    expect(await priceOf(s)).toBe(10000);
  });
});
