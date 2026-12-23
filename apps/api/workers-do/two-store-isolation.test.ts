import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { createDoClient, decodeRpc, encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';

// @runtime: workers
// D09-033 + D09-035 (AUDIT-MATRIX s3 item 21): the two-store negative control on real workerd (StoreDO SQLite + D1).
// Two stores, each with its own rows; every route family is probed AS store A against store B's ids and must answer
// refused / empty / not-found, and store B's rows must be byte-identical afterwards. The scope has two layers and each
// has its own probe: (1) StoreDO.bind() refuses a foreign store id on every entry point (STORE_MISMATCH),
// (2) the prisma-lite WriteEngine refuses a row carrying another storeId. Removing either turns this file red; the exact
// mutations are in the PR description. Table coverage lives in tests/unit/tenant-guard-schema-snapshot.test.ts (not repeated).
const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
const A = 'iso2-a';
const B = 'iso2-b';
const stubFor = (name: string) => e.STORE_DO.get(e.STORE_DO.idFromName(name));
type Answer = { ok: true; json: string } | { ok: false; code: string; status?: number };
const clientFor = (store: string, stubName = store) => {
  const stub = stubFor(stubName);
  return createDoClient(
    q => stub.query(store, q as never),
    m => stub.mutate(store, m as never)
  ) as any;
};
const sqlOf = <T>(name: string, fn: (sql: any) => T) =>
  runInDurableObject(stubFor(name), (_i, s) => fn(s.storage.sql));
const fingerprint = (name: string) =>
  sqlOf(name, sql => ({
    products: sql.exec('SELECT id, inventory, name FROM products ORDER BY id').toArray(),
    orders: sql.exec('SELECT count(*) AS n FROM orders').one().n,
    posts: sql.exec('SELECT id, title FROM blog_posts ORDER BY id').toArray(),
    closed: sql.exec("SELECT count(*) AS n FROM _identity WHERE k = 'closed'").one().n,
  }));

async function seed(store: string, tag: string) {
  const stub = stubFor(store);
  await stub.moneyOp(store, 'cancel', encodeRpc({ orderId: 'nope' })); // binds the store (a refusal, nothing written)
  await runInDurableObject(stub, (_i, s) => {
    s.storage.sql.exec(
      `INSERT INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Shop', ?, 'owner')`,
      store,
      store
    );
    s.storage.sql.exec(
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES (?, ?, 'Widget', ?, 1000, 5, 'active')`,
      `prod-${tag}`,
      store,
      `widget-${tag}`
    );
  });
  await clientFor(store).blogPost.create({
    data: { storeId: store, slug: `post-${tag}`, title: `post-${tag}`, content: 'x' },
  });
}

describe('two-store isolation (D09-033 / D09-035)', () => {
  it('seeds two stores; every route family as store A against store B ids is refused or empty, and B is untouched', async () => {
    await seed(A, 'a');
    await seed(B, 'b');
    // a real order in B: the thing A must not reach has to exist, or "refused" proves nothing
    const orderInB = (await stubFor(B).moneyOp(
      B,
      'createOrder',
      encodeRpc({
        lines: [{ productId: 'prod-b', quantity: 1 }],
        shippingAddress: { name: 'x' },
      })
    )) as Answer;
    if (!orderInB.ok) throw new Error(`createOrder in B refused: ${orderInB.code}`);
    const orderIdB = decodeRpc<{ orderId: string }>(orderInB.json).orderId;
    const postIdB = (await sqlOf(B, sql =>
      sql.exec("SELECT id FROM blog_posts WHERE slug = 'post-b'").one()
    ))!.id as string;
    const before = await fingerprint(B);
    expect(before.products).toHaveLength(1);
    expect(before.posts).toHaveLength(1);
    expect(before.orders).toBe(1);

    // --- read / list family (query): A's client sees only A; B's ids are invisible
    const a = clientFor(A);
    expect((await a.product.findMany()).map((p: any) => p.id)).toEqual(['prod-a']);
    expect(await a.product.findFirst({ where: { id: 'prod-b' } })).toBeNull();
    expect(await a.product.findUnique({ where: { id: 'prod-b' } })).toBeNull();
    expect(await a.product.count({ where: { id: 'prod-b' } })).toBe(0);
    expect(await a.blogPost.findMany({ where: { storeId: B } })).toEqual([]);

    // --- update / delete family (mutate): B's ids touch nothing
    const upd = await a.blogPost.updateMany({
      where: { slug: 'post-b' },
      data: { title: 'pwned' },
    });
    expect(upd.count).toBe(0);
    const del = await a.blogPost.deleteMany({ where: { slug: 'post-b' } });
    expect(del.count).toBe(0);
    await expect(
      a.blogPost.update({ where: { id: postIdB }, data: { title: 'pwned' } })
    ).rejects.toMatchObject({ code: 'P2025' });

    // --- a row that CARRIES store B's id, written through A's DO (WriteEngine own-store guard)
    const carried = await stubFor(A).mutate(A, {
      ops: [
        {
          model: 'BlogPost',
          op: 'create',
          args: { data: { storeId: B, slug: 'leak', title: 'leak', content: 'x' } },
        },
      ],
    });
    const OWN_STORE_ONLY = {
      ok: false,
      code: 'PRISMA_LITE',
      message: "prisma-lite: a write may only carry this store's storeId",
    };
    expect(carried).toMatchObject(OWN_STORE_ONLY);
    const carriedUpdate = await stubFor(A).mutate(A, {
      ops: [
        {
          model: 'BlogPost',
          op: 'updateMany',
          args: { where: { slug: 'post-a' }, data: { storeId: B } },
        },
      ],
    });
    expect(carriedUpdate).toMatchObject(OWN_STORE_ONLY);

    // --- money family: A's DO, B's product / order ids
    const money = async (name: string, args: object) =>
      (await stubFor(A).moneyOp(A, name, encodeRpc(args))) as Answer;
    const orderB = await money('createOrder', {
      lines: [{ productId: 'prod-b', quantity: 1 }],
      shippingAddress: { name: 'x' },
    });
    // B's product does not exist in A's DO
    expect(orderB).toMatchObject({ ok: false, code: 'PRODUCT_UNAVAILABLE' });
    expect(await money('cancel', { orderId: orderIdB })).toMatchObject({
      ok: false,
      code: 'ORDER_NOT_FOUND',
    });
    // control: the same calls on A's own ids go through, so the two refusals above are about whose id it is
    const orderA = await money('createOrder', {
      lines: [{ productId: 'prod-a', quantity: 1 }],
      shippingAddress: { name: 'x' },
    });
    if (!orderA.ok) throw new Error(`createOrder in A refused: ${orderA.code}`);
    expect(
      await money('cancel', { orderId: decodeRpc<{ orderId: string }>(orderA.json).orderId })
    ).toMatchObject({ ok: true });

    // --- stock family
    const adjust = async (productId: string) =>
      (await stubFor(A).stockOp(
        A,
        'adjustProduct',
        encodeRpc({ productId, quantity: -1, type: 'sale' })
      )) as Answer;
    expect(await adjust('prod-b')).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    expect(await adjust('prod-a')).toMatchObject({ ok: true }); // control

    // --- the same family against the WRONG DO (A's DO asked for store B): every entry point answers STORE_MISMATCH
    const s = stubFor(A);
    const mismatches: Answer[] = [
      (await s.query(B, [{ model: 'Product', op: 'findMany' }] as never)) as never,
      (await s.mutate(B, {
        ops: [{ model: 'BlogPost', op: 'deleteMany', args: {} }],
      } as never)) as never,
      (await s.stockOp(
        B,
        'adjustProduct',
        encodeRpc({ productId: 'prod-a', quantity: -1 })
      )) as never,
      (await s.moneyOp(B, 'cancel', encodeRpc({ orderId: 'x' }))) as never,
      (await s.authOp(B, 'userState', JSON.stringify({ userId: 'u' }))) as never,
      (await s.smartLayerOp(B, 'loadTurns', JSON.stringify([B, 'c1', 10]))) as never,
      (await s.addressOp(B, 'remove', encodeRpc({ userId: 'u', id: 'a' }))) as never,
      (await s.applySettings(B, encodeRpc({ name: 'pwned' }))) as never,
      (await s.patchSettings(B, encodeRpc({ fields: { name: 'pwned' } }))) as never,
      (await s.closeIfNoMoneyInFlight(B)) as never,
    ];
    for (const m of mismatches) expect(m).toMatchObject({ ok: false, code: 'STORE_MISMATCH' });
    // backupNow throws (it is not an answer-returning RPC); call it in-isolate so the rejection is observed, not unhandled
    const backup = await runInDurableObject(s, async inst => {
      try {
        await inst.backupNow(B);
        return 'ran';
      } catch (err) {
        return (err as Error).name;
      }
    });
    expect(backup).toBe('StoreMismatch');

    // --- and A's own data is intact, B's fingerprint is unchanged
    expect((await a.product.findMany()).map((p: any) => p.id)).toEqual(['prod-a']);
    expect(await fingerprint(B)).toEqual(before);
    expect(
      (await sqlOf(A, sql => sql.exec('SELECT count(*) AS n FROM blog_posts').one().n)) as number
    ).toBe(1);
    const readB = await stubFor(B).query(B, [{ model: 'Product', op: 'findMany' }] as never);
    expect(readB.ok && decodeRpc<any[][]>(readB.json)[0].map(r => r.id)).toEqual(['prod-b']);
  });
});
