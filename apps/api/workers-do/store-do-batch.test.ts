import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';

// COST-LIMITS-1216 (release 1): the StoreDO batch RPCs `stockOps` / `mutateMany` on real workerd. Release 2 starts calling them, so
// they must already be proven here: items run IN ORDER, each exactly like a single call (its own section and idempotency key),
// a refusal is that item's answer, and ONE item that throws is that item's `threw` and never the others'.
const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
const stubFor = (name: string) => e.STORE_DO.get(e.STORE_DO.idFromName(name));
type Item = { op: string; argsJson: string; key?: string };
const adjust = (quantity: number, key?: string, reference?: string): Item => ({
  op: 'adjustProduct',
  argsJson: encodeRpc({ productId: 'p1', quantity, type: 'sale', reference }),
  key,
});

async function seed(store: string, inventory: number) {
  const stub = stubFor(store);
  await stub.stockOp(store, 'setProduct', encodeRpc({ productId: 'nope', quantity: 0 })); // binds the store
  await runInDurableObject(stub, (_i, state) => {
    state.storage.sql.exec(
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES ('p1', ?, 'Widget', 'widget', 1000, ?, 'active')`,
      store,
      inventory
    );
  });
  return stub;
}
const stockOf = (stub: ReturnType<typeof stubFor>) =>
  runInDurableObject(
    stub,
    (_i, state) =>
      state.storage.sql.exec(`SELECT inventory FROM products WHERE id = 'p1'`).one()
        .inventory as number
  );
const isAnswerOk = (r: unknown) =>
  !!r && typeof r === 'object' && 'answer' in r && (r as { answer: { ok: boolean } }).answer.ok;

describe('StoreDO.stockOps', () => {
  it('runs the items in call order: the first removal wins, the second is refused as that item answer, stock is exact', async () => {
    const stub = await seed('batch-order', 10);
    const out = await stub.stockOps('batch-order', [adjust(-6), adjust(-6)]);
    expect(isAnswerOk(out[0])).toBe(true);
    expect(out[1]).toMatchObject({ answer: { ok: false, code: 'INSUFFICIENT_STOCK' } });
    expect(await stockOf(stub)).toBe(4);
    // the reverse order on a fresh store gives the mirror result: order is the contract
    const stub2 = await seed('batch-order-2', 10);
    const out2 = await stub2.stockOps('batch-order-2', [adjust(-11), adjust(-6)]);
    expect(out2[0]).toMatchObject({ answer: { ok: false, code: 'INSUFFICIENT_STOCK' } });
    expect(isAnswerOk(out2[1])).toBe(true);
    expect(await stockOf(stub2)).toBe(4);
  });

  it('each item keeps its own idempotency key: a repeated key applies once, in one batch and across batches', async () => {
    const stub = await seed('batch-keys', 10);
    const out = await stub.stockOps('batch-keys', [
      adjust(-3, 'order-1:p1:sale'),
      adjust(-3, 'order-1:p1:sale'),
      adjust(-2, 'order-2:p1:sale'),
    ]);
    expect(out.every(isAnswerOk)).toBe(true);
    expect((out[0] as { answer: { json: string } }).answer.json).toBe(
      (out[1] as { answer: { json: string } }).answer.json
    );
    expect(await stockOf(stub)).toBe(5); // 10 - 3 - 2: the repeated key did not remove twice
    await stub.stockOps('batch-keys', [
      adjust(-3, 'order-1:p1:sale'),
      adjust(-2, 'order-2:p1:sale'),
    ]);
    expect(await stockOf(stub)).toBe(5); // a later batch with the same keys replays, never re-applies
  });

  it('one item that THROWS is that item only; the others around it still run and keep their answers', async () => {
    const stub = await seed('batch-throw', 10);
    const out = await stub.stockOps('batch-throw', [
      adjust(-1, 'key-throw-a'),
      null as unknown as Item, // malformed: reading `.op` throws, which no refusal path covers
      adjust(-2, 'key-throw-c'),
    ]);
    expect(isAnswerOk(out[0])).toBe(true);
    expect(out[1]).toMatchObject({ threw: expect.any(String) });
    expect(isAnswerOk(out[2])).toBe(true);
    expect(await stockOf(stub)).toBe(7);
  });

  it('a closed or wrong-store batch answers per item (STORE_MISMATCH), it never throws the whole RPC', async () => {
    const stub = await seed('batch-bound', 10);
    const out = await stub.stockOps('batch-other-store', [adjust(-1)]);
    expect(out[0]).toMatchObject({ answer: { ok: false, code: 'STORE_MISMATCH', status: 403 } });
    expect(await stockOf(stub)).toBe(10);
  });
});

describe('StoreDO.mutateMany', () => {
  const page = (store: string, slug: string) => ({
    ops: [
      {
        model: 'StorePage',
        op: 'create',
        args: { data: { storeId: store, slug, title: slug, isPublished: true } },
      },
    ],
  });
  const slugs = async (stub: ReturnType<typeof stubFor>, store: string) => {
    const rows = await stub.query(store, [{ model: 'StorePage', op: 'findMany' }]);
    return rows.ok
      ? (decodeRpc<any[][]>(rows.json)[0]
          .map(r => r.slug)
          .sort() as string[])
      : [];
  };

  it('runs each item as its own section in order; a unique violation is that item answer and rolls back only itself', async () => {
    const stub = stubFor('batch-mut');
    const out = await stub.mutateMany('batch-mut', [
      page('batch-mut', 'a'),
      page('batch-mut', 'a'), // duplicate slug: refused
      page('batch-mut', 'b'),
    ]);
    expect(isAnswerOk(out[0])).toBe(true);
    expect(out[1]).toMatchObject({ answer: { ok: false, code: 'P2002' } });
    expect(isAnswerOk(out[2])).toBe(true);
    expect(await slugs(stub, 'batch-mut')).toEqual(['a', 'b']);
  });

  it('each item keeps its own replay key', async () => {
    const stub = stubFor('batch-mut-key');
    const once = { ...page('batch-mut-key', 'once'), key: 'mut-key-0001' };
    const out = await stub.mutateMany('batch-mut-key', [once, once]);
    expect(out.every(isAnswerOk)).toBe(true);
    expect(await slugs(stub, 'batch-mut-key')).toEqual(['once']);
    await stub.mutateMany('batch-mut-key', [once]);
    expect(await slugs(stub, 'batch-mut-key')).toEqual(['once']);
  });

  it('one FAILING item (an empty batch, refused as BAD_BATCH) is that item only; its error code is kept', async () => {
    const stub = stubFor('batch-mut-throw');
    const out = await stub.mutateMany('batch-mut-throw', [
      page('batch-mut-throw', 'x'),
      { ops: [] },
      page('batch-mut-throw', 'y'),
    ]);
    expect(isAnswerOk(out[0])).toBe(true);
    expect(out[1]).toMatchObject({ answer: { ok: false, code: 'BAD_BATCH' } });
    expect(isAnswerOk(out[2])).toBe(true);
    expect(await slugs(stub, 'batch-mut-throw')).toEqual(['x', 'y']);
  });
});
