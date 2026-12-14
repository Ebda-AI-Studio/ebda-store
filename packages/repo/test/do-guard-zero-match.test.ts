/**
 * The StoreDO write guard on a bulk write to a model the DO path does not own (`MODEL_NOT_WRITABLE`). The old per-row loop called the
 * guard once per MATCHED row, so such a call was an error only when a row would actually be written; with nothing matching it was
 * `{ count: 0 }`. The single-statement `updateMany` / `deleteMany` keep exactly that: zero matches is a silent `{ count: 0 }`, one match
 * still throws, and nothing is written either way. (A nested write on a child model reaches the same engine call, e.g. a nested
 * `deleteMany` on a relation, which the static top-level check in `checkMutation` cannot see.)
 */
import { describe, expect, it } from 'vitest';
import { createPrismaLite } from '../src/prisma-lite/client';
import { META, openSqlite } from './diff-harness';
import { nodeSqlRunner } from './node-sql';

const S = 'store-a';
function rig() {
  const db = openSqlite();
  const lite = createPrismaLite(META as never, nodeSqlRunner(db), 'store-do', {
    storeId: S,
  }) as never as { $guarded(g: unknown): Record<string, any> };
  db.exec(`
    INSERT INTO orders (id, store_id, order_number, subtotal, total, shipping_address, billing_address) VALUES ('o1', '${S}', '1', 1, 1, '{}', '{}');
  `);
  // only Product is "ported": Order is not
  const guarded = lite.$guarded({ writable: new Set(['Product']), stock: {} });
  const orders = () => (db.prepare('SELECT COUNT(*) AS n FROM orders').get() as { n: number }).n;
  const notes = () =>
    (db.prepare("SELECT notes FROM orders WHERE id = 'o1'").get() as { notes: string | null })
      .notes;
  return { guarded, orders, notes };
}

describe('write guard on a model the StoreDO path does not own', () => {
  it('deleteMany with NOTHING matching is { count: 0 }, silently', async () => {
    const { guarded, orders } = rig();
    expect(await guarded.order.deleteMany({ where: { id: 'nope' } })).toEqual({ count: 0 });
    expect(orders()).toBe(1);
  });

  it('deleteMany with ONE match still throws MODEL_NOT_WRITABLE and deletes nothing', async () => {
    const { guarded, orders } = rig();
    await expect(guarded.order.deleteMany({ where: { id: 'o1' } })).rejects.toMatchObject({
      code: 'MODEL_NOT_WRITABLE',
    });
    expect(orders()).toBe(1);
  });

  it('updateMany with NOTHING matching is { count: 0 }, silently', async () => {
    const { guarded, notes } = rig();
    expect(await guarded.order.updateMany({ where: { id: 'nope' }, data: { notes: 'x' } })).toEqual(
      { count: 0 }
    );
    expect(notes()).toBeNull();
  });

  it('updateMany with ONE match still throws MODEL_NOT_WRITABLE and writes nothing', async () => {
    const { guarded, notes } = rig();
    await expect(
      guarded.order.updateMany({ where: { id: 'o1' }, data: { notes: 'x' } })
    ).rejects.toMatchObject({ code: 'MODEL_NOT_WRITABLE' });
    expect(notes()).toBeNull();
  });

  it('a model the DO path DOES own is written normally (the guard is not skipped)', async () => {
    const { guarded } = rig();
    expect(await guarded.product.deleteMany({ where: { id: 'none' } })).toEqual({ count: 0 });
  });
});
