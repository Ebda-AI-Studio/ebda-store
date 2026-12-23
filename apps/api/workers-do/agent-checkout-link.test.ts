import { describe, expect, it, vi } from 'vitest';
import { env, applyD1Migrations, runInDurableObject } from 'cloudflare:test';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';
import { createPostgresRemovedClient, runWithRequestDb } from '@ebda/database';
import { CartService } from '../src/services/cart.service';
import { signCheckoutToken } from '../src/lib/wa/bridge/checkout-token';
import {
  mintAgentCheckoutLink,
  redeemAgentCheckout,
  takeAgentLinkQuota,
  LINK_CALLER_HOURLY_CAP,
} from '../src/lib/agent-checkout/link';
import { tamper } from '../../../tests/helpers/tamper';

// AGENT-CHECKOUT-LINK-1 on a real StoreDO (workerd): two stores, one link per store, nothing held, nothing overwritten.
vi.mock('../src/lib/derived-secret', () => ({ derivedSecret: () => Buffer.alloc(32, 7) }));
vi.mock('../src/services/feature.service', async orig => {
  const real = (await orig()) as Record<string, unknown>;
  const stub = { isFeatureEnabled: async () => true, getStoreFeatures: async () => ({}) };
  return { ...real, FeatureService: stub, featureService: stub };
});
const fault = { reads: false };
vi.mock('../src/lib/repo-factory', async orig => {
  const real = await orig<typeof import('../src/lib/repo-factory')>();
  return {
    ...real,
    storeRepo: async (id: string) => {
      if (fault.reads) throw new Error('database busy');
      return real.storeRepo(id);
    },
  };
});
const counters = new Map<string, number>();
const limiter = { up: true, fail: false };
const locks = new Set<string>();
vi.mock('../src/services/redis.service', () => ({
  redis: {
    acquireLock: async (k: string) => {
      if (limiter.fail) throw new Error('redis down');
      if (locks.has(k)) return false;
      locks.add(k);
      return true;
    },
    releaseLock: async (k: string) => {
      locks.delete(k);
    },
    isAvailable: () => limiter.up,
    incrementFixedWindow: async (k: string) => {
      if (limiter.fail) throw new Error('redis down');
      counters.set(k, (counters.get(k) ?? 0) + 1);
      return counters.get(k)!;
    },
  },
}));

const e = env as unknown as {
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: DurableObjectNamespace<StoreDO>;
};
const A = '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a';
const B = '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b';
const stub = (id: string) => e.STORE_DO.get(e.STORE_DO.idFromName(id));
const sql = <T>(id: string, q: string, ...a: unknown[]) =>
  runInDurableObject(stub(id), (_i, s) => s.storage.sql.exec(q, ...a).toArray() as T[]);
const num = async (id: string, q: string) => (await sql<{ n: number }>(id, q))[0]!.n;
const qtyIn = (id: string, session: string) =>
  num(
    id,
    `SELECT COALESCE(SUM(quantity),0) AS n FROM cart_items WHERE cart_id IN (SELECT id FROM carts WHERE session_id='${session}')`
  );
const run = <T>(f: () => Promise<T>) =>
  runWithRequestDb(() => createPostgresRemovedClient(() => undefined), f);

async function seedStore(id: string, slug: string, stock: number, price: number, second = false) {
  const T = Date.now();
  await e.PLATFORM_DB.prepare(
    "INSERT INTO stores (id, name, slug, owner_id, storage_backend, status, created_at, updated_at) VALUES (?1, ?2, ?3, 'owner', 'do', 'active', ?4, ?4)"
  )
    .bind(id, `Shop ${slug}`, slug, T)
    .run();
  await stub(id).seed({
    store: { id, slug, name: `Shop ${slug}`, currency: 'EGP', createdAt: T, updatedAt: T },
    products: [
      {
        id: `${slug}-p1`,
        storeId: id,
        name: 'Widget',
        slug: 'widget',
        price,
        inventory: stock,
        status: 'active',
        hasVariants: false,
        createdAt: T,
        updatedAt: T,
      },
      ...(second
        ? [
            {
              id: `${slug}-p2`,
              storeId: id,
              name: 'Gadget',
              slug: 'gadget',
              price,
              inventory: stock,
              status: 'active',
              hasVariants: false,
              createdAt: T,
              updatedAt: T,
            },
          ]
        : []),
    ],
  });
}

describe('agent checkout link on a real StoreDO', () => {
  it('fixture: two stores', async () => {
    setCfBindings(e as unknown as CfBindings);
    await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never);
    await seedStore(A, 'shop-a', 3, 10000);
    await seedStore(B, 'shop-b', 50, 25000);
  });

  it('mints a link with server prices, ids only in the token, and writes nothing', async () => {
    const r = await run(() => mintAgentCheckoutLink(A, [{ productId: 'shop-a-p1', quantity: 2 }]));
    expect(r).toMatchObject({ ok: true, preview: [{ quantity: 2, inStock: true }] });
    if (!r.ok) throw new Error('unreachable');
    const payload = JSON.parse(Buffer.from(r.token.split('.')[0]!, 'base64url').toString());
    expect(Object.keys(payload).sort()).toEqual(['exp', 'i', 's']);
    expect(payload.s).toBe(A);
    expect(payload.i).toEqual([{ p: 'shop-a-p1', q: 2 }]);
    expect(await num(A, 'SELECT count(*) AS n FROM carts')).toBe(0);
    expect(await num(A, 'SELECT inventory AS n FROM products')).toBe(3);
  });

  it("another store's product id is refused at mint (cart scoped to one store)", async () => {
    const r = await run(() => mintAgentCheckoutLink(B, [{ productId: 'shop-a-p1', quantity: 1 }]));
    expect(r).toEqual({ ok: false, bad: [{ productId: 'shop-a-p1', reason: 'not_sold_here' }] });
  });

  it("a store A link opened under store B is refused and adds nothing to B's cart", async () => {
    const r = await run(() => mintAgentCheckoutLink(A, [{ productId: 'shop-a-p1', quantity: 1 }]));
    if (!r.ok) throw new Error('mint failed');
    expect(await run(() => redeemAgentCheckout(B, r.token, 'sess-x'))).toEqual({
      redeemed: false,
      reason: 'invalid',
    });
    expect(await num(B, 'SELECT count(*) AS n FROM cart_items')).toBe(0);
  });

  it('opening adds the lines once; a replay adds nothing; a forged or Chat token is refused', async () => {
    const r = await run(() => mintAgentCheckoutLink(A, [{ productId: 'shop-a-p1', quantity: 2 }]));
    if (!r.ok) throw new Error('mint failed');
    expect(await run(() => redeemAgentCheckout(A, r.token, 'sess-1'))).toEqual({
      redeemed: true,
      added: 1,
      unavailable: 0,
    });
    expect(await run(() => redeemAgentCheckout(A, r.token, 'sess-1'))).toMatchObject({ added: 0 });
    expect(await qtyIn(A, 'sess-1')).toBe(2);
    expect(await run(() => redeemAgentCheckout(A, tamper(r.token), 'sess-2'))).toMatchObject({
      redeemed: false,
    });
    const chat = signCheckoutToken({
      storeId: A,
      items: [{ variantId: 'shop-a-p1', quantity: 1 }],
      bk: 'x',
    });
    expect(await run(() => redeemAgentCheckout(A, chat, 'sess-3'))).toMatchObject({
      redeemed: false,
    });
  });

  it("opening never overwrites the shopper's own cart: their line stays as it is", async () => {
    await run(() => CartService.addItem(A, 'sess-own', 'shop-a-p1', 1));
    const r = await run(() => mintAgentCheckoutLink(A, [{ productId: 'shop-a-p1', quantity: 2 }]));
    if (!r.ok) throw new Error('mint failed');
    expect(await run(() => redeemAgentCheckout(A, r.token, 'sess-own'))).toMatchObject({
      added: 0,
    });
    expect(await qtyIn(A, 'sess-own')).toBe(1);
  });

  it('a bulk add that fails after saving a line leaves the asked quantities, not more', async () => {
    const C = '0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c';
    await seedStore(C, 'shop-c', 50, 10000, true);
    const r = await run(() =>
      mintAgentCheckoutLink(C, [
        { productId: 'shop-c-p1', quantity: 2 },
        { productId: 'shop-c-p2', quantity: 3 },
      ])
    );
    if (!r.ok) throw new Error('mint failed');
    const bulk = CartService.addItems.bind(CartService);
    const spy = vi
      .spyOn(CartService, 'addItems')
      .mockImplementationOnce(async (store, session, items, customer) => {
        await bulk(store, session, items.slice(0, 1), customer);
        throw new Error('failed after the first line');
      });
    expect(await run(() => redeemAgentCheckout(C, r.token, 'sess-part'))).toMatchObject({
      added: 2,
      unavailable: 0,
    });
    spy.mockRestore();
    expect(await qtyIn(C, 'sess-part')).toBe(5);
  });

  it('holds no stock: more than is on the shelf is flagged at mint, refused at open, shelf untouched', async () => {
    const r = await run(() => mintAgentCheckoutLink(A, [{ productId: 'shop-a-p1', quantity: 5 }]));
    expect(r).toMatchObject({ ok: true, preview: [{ inStock: false }] });
    if (!r.ok) throw new Error('mint failed');
    expect(await run(() => redeemAgentCheckout(A, r.token, 'sess-big'))).toMatchObject({
      redeemed: true,
      added: 0,
      unavailable: 1,
      unavailableNames: [{ name: 'Widget', nameAr: null }],
    });
    expect(await num(A, 'SELECT inventory AS n FROM products')).toBe(3);
  });

  it('a product that no longer exists is counted, with no name', async () => {
    await sql(
      B,
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES ('shop-b-gone', ?, 'Gone', 'gone', 5000, 5, 'active')`,
      B
    );
    const r = await run(() =>
      mintAgentCheckoutLink(B, [{ productId: 'shop-b-gone', quantity: 1 }])
    );
    if (!r.ok) throw new Error('mint failed');
    await sql(B, "DELETE FROM products WHERE id = 'shop-b-gone'");
    expect(await run(() => redeemAgentCheckout(B, r.token, 'sess-gone'))).toEqual({
      redeemed: true,
      added: 0,
      unavailable: 1,
    });
  });

  it('a price change is picked up when the shopper opens it (the token carries no price)', async () => {
    const r = await run(() => mintAgentCheckoutLink(B, [{ productId: 'shop-b-p1', quantity: 1 }]));
    if (!r.ok) throw new Error('mint failed');
    await sql(B, "UPDATE products SET price = 30000 WHERE id = 'shop-b-p1'");
    await run(() => redeemAgentCheckout(B, r.token, 'sess-price'));
    const cart = await run(() => CartService.view(B, 'sess-price'));
    expect(cart.subtotal).toBe(30000);
  });

  it('a product that needs personal text is not counted as added, and is named', async () => {
    await sql(
      B,
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status, personalisation) VALUES ('shop-b-text', ?, 'Engraved', 'engraved', 5000, 5, 'active', '{"enabled":true,"required":true,"label":"Name","maxLength":20}')`,
      B
    );
    const r = await run(() =>
      mintAgentCheckoutLink(B, [
        { productId: 'shop-b-p1', quantity: 1 },
        { productId: 'shop-b-text', quantity: 1 },
      ])
    );
    if (!r.ok) throw new Error('mint failed');
    expect(await run(() => redeemAgentCheckout(B, r.token, 'sess-text'))).toEqual({
      redeemed: true,
      added: 1,
      unavailable: 1,
      personalise: [{ name: 'Engraved', nameAr: null }],
      unavailableNames: [{ name: 'Engraved', nameAr: null }],
    });
    expect(await qtyIn(B, 'sess-text')).toBe(1);
  });

  it('the same product twice is one line; the sum obeys the quantity limit', async () => {
    const r = await run(() =>
      mintAgentCheckoutLink(B, [
        { productId: 'shop-b-p1', quantity: 2 },
        { productId: 'shop-b-p1', quantity: 3 },
      ])
    );
    if (!r.ok) throw new Error('mint failed');
    const payload = JSON.parse(Buffer.from(r.token.split('.')[0]!, 'base64url').toString());
    expect(payload.i).toEqual([{ p: 'shop-b-p1', q: 5 }]);
    expect(r.preview).toHaveLength(1);
    const over = await run(() =>
      mintAgentCheckoutLink(B, [
        { productId: 'shop-b-p1', quantity: 60 },
        { productId: 'shop-b-p1', quantity: 60 },
      ])
    );
    expect(over).toEqual({ ok: false, bad: [], invalid: 'quantity' });
  });

  it('a product with variants is refused without one, and the refusal lists its variants', async () => {
    const T = Date.now();
    await stub(B).seed({
      products: [
        {
          id: 'shop-b-ring',
          storeId: B,
          name: 'Ring',
          slug: 'ring',
          price: 12000,
          inventory: 0,
          status: 'active',
          hasVariants: true,
          createdAt: T,
          updatedAt: T,
        },
      ],
      variants: [
        {
          id: 'shop-b-ring-l',
          productId: 'shop-b-ring',
          title: 'Large',
          price: 12000,
          inventory: 5,
          isActive: true,
          createdAt: T,
          updatedAt: T,
        },
      ],
    });
    const r = await run(() =>
      mintAgentCheckoutLink(B, [{ productId: 'shop-b-ring', quantity: 1 }])
    );
    expect(r).toEqual({
      ok: false,
      bad: [
        {
          productId: 'shop-b-ring',
          reason: 'needs_variant',
          title: 'Ring',
          // the seed helper titles a variant with its id
          variants: [{ id: 'shop-b-ring-l', title: 'shop-b-ring-l' }],
        },
      ],
    });
  });

  it('two openings of one link at the same moment leave the asked quantity', async () => {
    const r = await run(() => mintAgentCheckoutLink(A, [{ productId: 'shop-a-p1', quantity: 1 }]));
    if (!r.ok) throw new Error('mint failed');
    // the shopper already has a cart, so both openings add to the same one
    await run(() => CartService.getOrCreate(A, 'sess-twice'));
    await Promise.all([
      run(() => redeemAgentCheckout(A, r.token, 'sess-twice')),
      run(() => redeemAgentCheckout(A, r.token, 'sess-twice')),
    ]);
    expect(await qtyIn(A, 'sess-twice')).toBe(1);
    expect(locks.size).toBe(0);
  });

  it('a lock service that is down does not stop a link from opening', async () => {
    const r = await run(() => mintAgentCheckoutLink(A, [{ productId: 'shop-a-p1', quantity: 1 }]));
    if (!r.ok) throw new Error('mint failed');
    limiter.fail = true;
    try {
      const out = await run(() => redeemAgentCheckout(A, r.token, 'sess-nolock'));
      expect(out).toMatchObject({ redeemed: true, added: 1 });
    } finally {
      limiter.fail = false;
    }
    expect(await qtyIn(A, 'sess-nolock')).toBe(1);
  });

  it('a database error on open answers an error (retry), never "unavailable" items', async () => {
    const r = await run(() => mintAgentCheckoutLink(B, [{ productId: 'shop-b-p1', quantity: 1 }]));
    if (!r.ok) throw new Error('mint failed');
    fault.reads = true;
    try {
      await expect(run(() => redeemAgentCheckout(B, r.token, 'sess-err'))).rejects.toMatchObject({
        statusCode: 503,
      });
    } finally {
      fault.reads = false;
    }
    expect(await qtyIn(B, 'sess-err')).toBe(0);
  });

  it('is rate limited per caller', async () => {
    for (let i = 0; i < LINK_CALLER_HOURLY_CAP; i++) await takeAgentLinkQuota(A, '1.2.3.4');
    await expect(takeAgentLinkQuota(A, '1.2.3.4')).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    await takeAgentLinkQuota(A, '5.6.7.8');
  });

  it('a caller over its own limit does not spend the store allowance', async () => {
    const key = `agent-link:s:${B}`;
    counters.delete(key);
    for (let i = 0; i < LINK_CALLER_HOURLY_CAP; i++) await takeAgentLinkQuota(B, '2.2.2.2');
    const used = counters.get(key);
    for (let i = 0; i < 10; i++)
      await expect(takeAgentLinkQuota(B, '2.2.2.2')).rejects.toMatchObject({
        code: 'RATE_LIMITED',
      });
    expect(counters.get(key)).toBe(used);
  });

  it('addresses in one IPv6 range share one allowance', async () => {
    for (let i = 0; i < LINK_CALLER_HOURLY_CAP; i++)
      await takeAgentLinkQuota(A, `2001:db8:1:2:${i}::1`);
    await expect(takeAgentLinkQuota(A, '2001:db8:1:2:ffff::9')).rejects.toMatchObject({
      code: 'RATE_LIMITED',
    });
  });

  it('no address is refused and cannot block others; a down counter refuses with a clear answer', async () => {
    await expect(takeAgentLinkQuota(A, undefined)).rejects.toMatchObject({
      code: 'CALLER_UNKNOWN',
    });
    await takeAgentLinkQuota(A, '8.8.4.4');
    limiter.up = false;
    await expect(takeAgentLinkQuota(A, '8.8.4.5')).rejects.toMatchObject({
      code: 'LIMITER_UNAVAILABLE',
    });
    limiter.up = true;
    limiter.fail = true;
    await expect(takeAgentLinkQuota(A, '8.8.4.6')).rejects.toMatchObject({
      code: 'LIMITER_UNAVAILABLE',
    });
    limiter.fail = false;
  });
});
