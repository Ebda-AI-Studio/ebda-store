import { describe, expect, it, vi } from 'vitest';
import { env, applyD1Migrations, runInDurableObject } from 'cloudflare:test';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';

// WA-RPC (audit): the REAL do-port against a REAL StoreDO on workerd. Proves createOrderFromChat idempotency (one order, one stock
// movement, however often the key replays), stock refusal, recordCodOutcome (confirm / refuse / no_reply / replay / late refusal
// never undoes a confirmed order), tenant isolation, addresses (find-or-create, idempotent) and the gate.
const sent: Array<{ name: string }> = [];
vi.mock('../src/lib/inngest/client', async orig => {
  const real = (await orig()) as { inngest: Record<string, unknown> };
  return {
    ...real,
    inngest: new Proxy(real.inngest, {
      get: (t, k) =>
        k === 'send'
          ? async (e: { name: string }) => {
              const g = globalThis as { __failSend?: boolean };
              if (g.__failSend) {
                g.__failSend = false;
                throw new Error('queue down');
              }
              sent.push(e);
            }
          : t[k as string],
    }),
  };
});
vi.mock('../src/lib/derived-secret', () => ({ derivedSecret: () => Buffer.alloc(32, 7) }));
// plan feature flags are read from the platform tables, which this DB-less lane does not stand up (not the code under test)
vi.mock('../src/services/feature.service', async orig => {
  const real = (await orig()) as Record<string, unknown>;
  const stub = { isFeatureEnabled: async () => true, getStoreFeatures: async () => ({}) };
  return { ...real, FeatureService: stub, featureService: stub };
});
const seen = new Set<string>();
vi.mock('../src/services/redis.service', () => ({
  redis: {
    exists: async (k: string) => (seen.has(k) ? 1 : 0),
    set: async (k: string) => {
      seen.add(k);
      return 'OK';
    },
  },
}));

import { createPostgresRemovedClient, runWithRequestDb } from '@ebda/database';
import { buyerKeyFor, EGYPT_GOVERNORATES } from '@ebda/shared';
import { PaymentService } from '../src/services/payment-providers/payment.factory';
import { createBridge } from '../src/lib/wa/bridge/service';
import { redeemWaCheckout } from '../src/lib/wa/bridge/redeem';
import { CartService } from '../src/services/cart.service';
import { restoreCartIntoSession } from '../src/services/cart-email-optin.service';
import { signCartRestoreToken } from '../src/lib/cart-restore-token';
import { createDoPort, refusalOf } from '../src/lib/wa/bridge/do-port';
import { tamper } from '../../../tests/helpers/tamper';

const e = env as unknown as {
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: DurableObjectNamespace<StoreDO>;
};
const A = '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a';
const B = '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b';
const BK = 'e8771d4105457e95d06a8589827d6c09043f73bb1750f2ef525bccbc22d67edd';
const buyer = {
  buyerKey: BK,
  phoneE164: '+201001234567',
  name: 'Mona Adel',
  locale: 'ar' as const,
};
const stub = (id: string) => e.STORE_DO.get(e.STORE_DO.idFromName(id));
const sql = <T>(id: string, q: string, ...a: unknown[]) =>
  runInDurableObject(stub(id), (_i, s) => s.storage.sql.exec(q, ...a).toArray() as T[]);
const num = async (id: string, q: string) => (await sql<{ n: number }>(id, q))[0]!.n;
// Calls run inside the same request wrapper the Worker uses (worker.ts withWorkerContext): any Prisma call is POSTGRES_REMOVED.
const inner = createBridge({
  port: createDoPort(),
  storefrontUrl: async () => 'https://shop.example',
  buyerKeySecret: () => 'ebda-suite-buyer-key-test-v1',
});
const bridge = () =>
  new Proxy(inner, {
    get:
      (t, k) =>
      (...a: unknown[]) =>
        runWithRequestDb(
          () => createPostgresRemovedClient(() => undefined),
          () =>
            (t as never as Record<string, (...x: unknown[]) => Promise<unknown>>)[k as string]!(
              ...a
            )
        ),
  }) as typeof inner;

async function seedStore(id: string, slug: string, stock: number) {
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
        price: 10000,
        inventory: stock,
        status: 'active',
        hasVariants: false,
        createdAt: T,
        updatedAt: T,
      },
    ],
  });
  await sql(
    id,
    "INSERT OR IGNORE INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Shop', ?, 'owner')",
    id,
    slug
  );
  await sql(
    id,
    "INSERT INTO store_whatsapp_links (store_id, linked, entitlement_automation, entitlement_status, entitlement_valid_until) VALUES (?, 1, 1, 'active', ?)",
    id,
    Date.now() + 86_400_000
  );
  for (const [p, extra] of [
    ['cod', '{}'],
    ['instapay', '{"handle":"shop@instapay","accountName":"Shop"}'],
  ] as const)
    await sql(
      id,
      'INSERT INTO payment_configs (id, store_id, provider, is_enabled, settings) VALUES (?, ?, ?, 1, ?)',
      `pc-${p}-${id}`,
      id,
      p,
      extra
    );
}

describe('WhatsAppBridge on a real StoreDO', () => {
  it('fixture: two stores, one with 3 in stock', async () => {
    setCfBindings(e as unknown as CfBindings);
    await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never);
    await seedStore(A, 'shop-a', 3);
    await seedStore(B, 'shop-b', 50);
  });

  it('profile + catalog come from the store; an unknown store is not_found and an unlinked one not_linked', async () => {
    const b = bridge();
    const p = await b.getStoreProfile(A);
    expect(p).toMatchObject({
      ok: true,
      value: {
        name: 'Shop shop-a',
        currency: 'EGP',
        codEnabled: true,
        paymentMethods: ['cod', 'instapay'],
      },
    });
    const cat = await b.listCatalog(A, null, 10);
    expect(cat.ok && cat.value.items.map(i => i.priceMinor)).toEqual([10000]);
    expect(await b.getStoreProfile('0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c')).toMatchObject({
      ok: false,
      reason: 'not_found',
    });
    await sql(B, 'UPDATE store_whatsapp_links SET linked = 0');
    expect(await b.getStoreProfile(B)).toMatchObject({ ok: false, reason: 'not_linked' });
    await sql(B, 'UPDATE store_whatsapp_links SET linked = 1');
  });

  it("createOrderFromChat: the same key five times, concurrently, is ONE order and ONE stock movement; the total is the Store's", async () => {
    const b = bridge();
    const req = {
      items: [{ variantId: 'shop-a-p1', quantity: 2 }],
      buyer,
      address: { area: 'Maadi', street: '9 Road 233' },
      paymentMethod: 'cod',
      idempotencyKey: 'idem-key-aaaa1',
    };
    const answers = await Promise.all(
      Array.from({ length: 5 }, () => b.createOrderFromChat(A, req))
    );
    const ids = new Set(answers.map(a => (a.ok ? a.value.orderId : a.reason)));
    expect(ids.size).toBe(1);
    expect(answers[0]).toMatchObject({ ok: true, value: { totalMinor: expect.any(Number) } });
    expect(await num(A, 'SELECT count(*) AS n FROM orders')).toBe(1);
    expect(await num(A, 'SELECT inventory AS n FROM products')).toBe(1);
    expect(await num(A, 'SELECT count(*) AS n FROM inventory_history')).toBe(1);
    expect(
      (
        await sql<{ source: string; payment_status: string }>(
          A,
          'SELECT source, payment_status FROM orders'
        )
      )[0]
    ).toMatchObject({ source: 'whatsapp', payment_status: 'unpaid' });
    expect(sent.some(x => x.name === 'order/created')).toBe(true);
  });

  it('stock: the last unit goes to exactly one of two concurrent orders, the other is out_of_stock and takes nothing', async () => {
    const b = bridge();
    const mk = (k: string) =>
      b.createOrderFromChat(A, {
        items: [{ variantId: 'shop-a-p1', quantity: 1 }],
        buyer,
        address: { area: 'x', street: 'y' },
        paymentMethod: 'cod',
        idempotencyKey: k,
      });
    const [r1, r2] = await Promise.all([mk('idem-key-bbbb1'), mk('idem-key-bbbb2')]);
    expect([r1.ok, r2.ok].sort()).toEqual([false, true]);
    const lost = (r1.ok ? r2 : r1) as { reason: string; outOfStock?: string[] };
    expect(lost).toMatchObject({ reason: 'out_of_stock', outOfStock: ['shop-a-p1'] });
    expect(await num(A, 'SELECT inventory AS n FROM products')).toBe(0);
    expect(await num(A, 'SELECT count(*) AS n FROM orders')).toBe(2);
  });

  it('a disabled payment method is refused without writing', async () => {
    const r = await bridge().createOrderFromChat(B, {
      items: [{ variantId: 'shop-b-p1', quantity: 1 }],
      buyer,
      address: { area: 'x', street: 'y' },
      paymentMethod: 'link',
      idempotencyKey: 'idem-key-cccc1',
    });
    expect(r).toMatchObject({ ok: false, reason: 'payment_method_disabled' });
    expect(await num(B, 'SELECT count(*) AS n FROM orders')).toBe(0);
  });

  it('recordCodOutcome: confirm moves pending to confirmed once; a replay is a no-op; a refusal cancels once and restocks once', async () => {
    const b = bridge();
    const first = (
      await sql<{ id: string; order_number: string }>(
        A,
        'SELECT id, order_number FROM orders ORDER BY created_at LIMIT 1'
      )
    )[0]!;
    // make the order older than the answer (the consumer ignores an answer that predates the order)
    const at = new Date(Date.now() + 5000).toISOString();
    const r = await b.recordCodOutcome(A, {
      orderId: first.id,
      outcome: 'confirmed',
      at,
      idempotencyKey: 'idem-cod-0001',
    });
    expect(r).toEqual({ ok: true, value: { orderNumber: first.order_number } });
    expect(
      (await sql<{ status: string }>(A, 'SELECT status FROM orders WHERE id = ?', first.id))[0]!
        .status
    ).toBe('confirmed');
    expect(
      await b.recordCodOutcome(A, {
        orderId: first.id,
        outcome: 'confirmed',
        at,
        idempotencyKey: 'idem-cod-0001',
      })
    ).toEqual(r);
    await b.recordCodOutcome(A, {
      orderId: first.id,
      outcome: 'refused',
      at,
      idempotencyKey: 'idem-cod-0002',
    });
    // a refusal on a confirmed, still-unshipped, unpaid COD order cancels it and puts the 2 units back ONCE; a second refusal is a no-op
    expect(
      (await sql<{ status: string }>(A, 'SELECT status FROM orders WHERE id = ?', first.id))[0]!
        .status
    ).toBe('cancelled');
    expect(await num(A, 'SELECT inventory AS n FROM products')).toBe(2);
    await b.recordCodOutcome(A, {
      orderId: first.id,
      outcome: 'refused',
      at,
      idempotencyKey: 'idem-cod-0003',
    });
    expect(await num(A, 'SELECT inventory AS n FROM products')).toBe(2);
    // a confirmation arriving after the cancel does not resurrect it
    await b.recordCodOutcome(A, {
      orderId: first.id,
      outcome: 'confirmed',
      at,
      idempotencyKey: 'idem-cod-0006',
    });
    expect(
      (await sql<{ status: string }>(A, 'SELECT status FROM orders WHERE id = ?', first.id))[0]!
        .status
    ).toBe('cancelled');
  });

  it('recordCodOutcome: no_reply changes nothing; an order of another store is not_found (tenant isolation)', async () => {
    const b = bridge();
    const o = (
      await sql<{ id: string }>(A, "SELECT id FROM orders WHERE status = 'pending' LIMIT 1")
    )[0]!;
    await b.recordCodOutcome(A, {
      orderId: o.id,
      outcome: 'no_reply',
      at: new Date(Date.now() + 5000).toISOString(),
      idempotencyKey: 'idem-cod-0004',
    });
    expect(
      (await sql<{ status: string }>(A, 'SELECT status FROM orders WHERE id = ?', o.id))[0]!.status
    ).toBe('pending');
    expect(
      await b.recordCodOutcome(B, {
        orderId: o.id,
        outcome: 'refused',
        at: new Date().toISOString(),
        idempotencyKey: 'idem-cod-0005',
      })
    ).toMatchObject({ ok: false, reason: 'not_found' });
    expect(await b.getOrderStatus(B, 'whatever', BK)).toMatchObject({
      ok: false,
      reason: 'not_found',
    });
  });

  it('addresses: saved find-or-create by buyer key, idempotent, tenant-scoped; the inline order address is remembered', async () => {
    const b = bridge();
    const a1 = await b.saveCustomerAddress(B, BK, {
      label: 'Work',
      area: 'Zamalek',
      street: '1 Brazil St',
    });
    const a2 = await b.saveCustomerAddress(B, BK, {
      label: 'Work',
      area: 'Zamalek',
      street: '1 Brazil St',
    });
    expect(a1.ok && a2.ok && a1.value.address.id === a2.value.address.id).toBe(true);
    expect(await num(B, 'SELECT count(*) AS n FROM customers WHERE buyer_key IS NOT NULL')).toBe(1);
    expect(await b.getCustomerAddresses(B, BK)).toMatchObject({
      ok: true,
      value: { items: [{ area: 'Zamalek' }] },
    });
    // store A got the buyer's address from the order placed there, store B's data is not visible in A
    const inA = await b.getCustomerAddresses(A, BK);
    expect(inA.ok && inA.value.items.map(i => i.area)).toEqual(
      expect.not.arrayContaining(['Zamalek'])
    );
    // an order by saved addressId
    const ord = await b.createOrderFromChat(B, {
      items: [{ variantId: 'shop-b-p1', quantity: 1 }],
      buyer,
      addressId: a1.ok ? a1.value.address.id : '',
      paymentMethod: 'instapay',
      idempotencyKey: 'idem-key-dddd1',
    });
    expect(ord).toMatchObject({ ok: true, value: { instapay: { ipa: 'shop@instapay' } } });
    const st = await b.listCustomerOrders(B, BK, 5);
    expect(st.ok && st.value.items.length).toBe(1);
    expect(
      await b.getOrderStatus(B, ord.ok ? ord.value.orderNumber : '', 'f'.repeat(64))
    ).toMatchObject({ ok: false, reason: 'not_found' });
  });

  it('checkout link (WA-RPC-F1): redeems into a session cart once, re-priced by the Store; a replay adds nothing; another store or a forged token is refused', async () => {
    const link = await bridge().createCheckoutLink(B, {
      items: [{ variantId: 'shop-b-p1', quantity: 2 }],
      buyer,
    });
    expect(link.ok).toBe(true);
    const token = new URL(
      (link as { value: { checkoutUrl: string } }).value.checkoutUrl
    ).searchParams.get('t')!;
    const run = <T>(f: () => Promise<T>) =>
      runWithRequestDb(() => createPostgresRemovedClient(() => undefined), f);
    const first = await run(() => redeemWaCheckout(B, token, 'sess-1'));
    expect(first).toEqual({ redeemed: true, added: 1, unavailable: 0 });
    expect(await run(() => redeemWaCheckout(B, token, 'sess-1'))).toEqual({
      redeemed: true,
      added: 0,
      unavailable: 0,
    });
    expect(await num(B, 'SELECT count(*) AS n FROM cart_items')).toBe(1);
    expect(await num(B, 'SELECT quantity AS n FROM cart_items')).toBe(2);
    expect(await run(() => redeemWaCheckout(A, token, 'sess-2'))).toEqual({
      redeemed: false,
      reason: 'invalid',
    });
    expect(await run(() => redeemWaCheckout(B, tamper(token), 'sess-3'))).toEqual({
      redeemed: false,
      reason: 'invalid',
    });
  });

  it('checkout link: a product that needs personal text is skipped by the cart, so it is counted unavailable, not added', async () => {
    await sql(
      B,
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status, personalisation) VALUES ('shop-b-text', ?, 'Engraved', 'engraved', 5000, 5, 'active', '{"enabled":true,"required":true,"label":"Name","maxLength":20}')`,
      B
    );
    const link = await bridge().createCheckoutLink(B, {
      items: [
        { variantId: 'shop-b-p1', quantity: 1 },
        { variantId: 'shop-b-text', quantity: 1 },
      ],
      buyer,
    });
    expect(link.ok).toBe(true); // the engraved product is a real, sellable one: only the cart turns it down
    const token = new URL(
      (link as { value: { checkoutUrl: string } }).value.checkoutUrl
    ).searchParams.get('t')!;
    expect(
      await runWithRequestDb(
        () => createPostgresRemovedClient(() => undefined),
        () => redeemWaCheckout(B, token, 'sess-text')
      )
    ).toEqual({
      redeemed: true,
      added: 1,
      unavailable: 1,
      personalise: [{ name: 'Engraved', nameAr: null }],
      unavailableNames: [{ name: 'Engraved', nameAr: null }],
    });
  });

  it('checkout link: two openings at the same moment leave the asked quantity', async () => {
    const link = await bridge().createCheckoutLink(B, {
      items: [{ variantId: 'shop-b-p1', quantity: 1 }],
      buyer,
    });
    const token = new URL(
      (link as { value: { checkoutUrl: string } }).value.checkoutUrl
    ).searchParams.get('t')!;
    const run = <T>(f: () => Promise<T>) =>
      runWithRequestDb(() => createPostgresRemovedClient(() => undefined), f);
    // the shopper already has a cart, so both openings add to the same one
    await run(() => CartService.getOrCreate(B, 'sess-twice'));
    await Promise.all([
      run(() => redeemWaCheckout(B, token, 'sess-twice')),
      run(() => redeemWaCheckout(B, token, 'sess-twice')),
    ]);
    expect(
      await num(
        B,
        "SELECT COALESCE(SUM(quantity),0) AS n FROM cart_items WHERE cart_id IN (SELECT id FROM carts WHERE session_id='sess-twice')"
      )
    ).toBe(1);
  });

  it('email cart link: two openings at the same moment leave the asked quantity', async () => {
    const run = <T>(f: () => Promise<T>) =>
      runWithRequestDb(() => createPostgresRemovedClient(() => undefined), f);
    await run(() =>
      CartService.addItems(B, 'sess-mail-source', [{ productId: 'shop-b-p1', quantity: 1 }])
    );
    const [source] = await sql<{ id: string }>(
      B,
      "SELECT id FROM carts WHERE session_id='sess-mail-source'"
    );
    const token = signCartRestoreToken(B, source!.id);
    // the shopper already has a cart, so both openings add to the same one
    await run(() => CartService.getOrCreate(B, 'sess-mail-twice'));
    await Promise.all([
      run(() => restoreCartIntoSession(B, token, 'sess-mail-twice')),
      run(() => restoreCartIntoSession(B, token, 'sess-mail-twice')),
    ]);
    expect(
      await num(
        B,
        "SELECT COALESCE(SUM(quantity),0) AS n FROM cart_items WHERE cart_id IN (SELECT id FROM carts WHERE session_id='sess-mail-twice')"
      )
    ).toBe(1);
  });

  it('a cart link leaves a hand-added line as it is, and adds it again once it was removed', async () => {
    const run = <T>(f: () => Promise<T>) =>
      runWithRequestDb(() => createPostgresRemovedClient(() => undefined), f);
    const link = await bridge().createCheckoutLink(B, {
      items: [{ variantId: 'shop-b-p1', quantity: 1 }],
      buyer,
    });
    const token = new URL(
      (link as { value: { checkoutUrl: string } }).value.checkoutUrl
    ).searchParams.get('t')!;
    const [source] = await sql<{ id: string }>(
      B,
      "SELECT id FROM carts WHERE session_id='sess-mail-source'"
    );
    const mail = signCartRestoreToken(B, source!.id);
    const mine = "cart_id IN (SELECT id FROM carts WHERE session_id='sess-hand')";
    const qty = () => num(B, `SELECT COALESCE(SUM(quantity),0) AS n FROM cart_items WHERE ${mine}`);

    // two by hand stay two
    await run(() => CartService.addItem(B, 'sess-hand', 'shop-b-p1', 1));
    await run(() => CartService.addItem(B, 'sess-hand', 'shop-b-p1', 1));
    expect(await qty()).toBe(2);
    await run(() => redeemWaCheckout(B, token, 'sess-hand'));
    await run(() => restoreCartIntoSession(B, mail, 'sess-hand'));
    expect(await qty()).toBe(2);

    for (const open of [
      () => redeemWaCheckout(B, token, 'sess-hand'),
      () => restoreCartIntoSession(B, mail, 'sess-hand'),
    ]) {
      await sql(B, `DELETE FROM cart_items WHERE ${mine}`);
      await run<unknown>(open);
      expect(await qty()).toBe(1);
    }
  });
});

const C = '0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c';
// The bridge recomputes the buyer key from the phone (Ruling WA-BRIDGE-BIND-1, WA-2): each phone carries its pinned vector key
// (tests/vectors/ebda-wa/buyer-key.json), so these orders are consistent buyers, not mismatches.
const KEY_OF: Record<string, string> = {
  '+201001234567': 'e8771d4105457e95d06a8589827d6c09043f73bb1750f2ef525bccbc22d67edd',
  '+201112345678': '6ceb45953633dabff779c18ba4035a9fe58480c8383c822f93684a541a5c7cf5',
  '+201212345678': 'e60124811e966cf6a4b953e5ef6fcc922593cf49f579bdbec82f97cae902c538',
  '+201512345678': '579c854eab21f3746ff0d980995474cb23a3c0b22651f3993f8e4281b4a46863',
};
const cod = (key: string, id = 'shop-c-p1', qty = 1, phone = buyer.phoneE164) => ({
  items: [{ variantId: id, quantity: qty }],
  buyer: { ...buyer, phoneE164: phone, buyerKey: KEY_OF[phone] ?? buyer.buyerKey },
  address: { area: 'Maadi', street: '9 Road 233' },
  paymentMethod: 'cod' as const,
  idempotencyKey: key,
});

// Ebda Chat sends the area as the shopper typed it and no governorate; the store holds one price per area (shipping settings,
// and the setup question of DELIVERY-PRICE-BEFORE-OPEN-1). The prices are written straight into the store, so this also holds for
// a shop that had prices before that question existed.
describe('the delivery fee of a chat order in a shop with area prices', () => {
  const D = '0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d0d';
  const E = '0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e0e';
  const price = (id: string, fee: (governorate: string, area: string) => number) =>
    runInDurableObject(stub(id), (_i, s) => {
      s.storage.sql.exec('DELETE FROM shipping_area_rates');
      for (const g of EGYPT_GOVERNORATES)
        for (const a of g.areas)
          s.storage.sql.exec(
            'INSERT INTO shipping_area_rates (id, store_id, governorate, governorate_ar, area, area_ar, delivery_fee) VALUES (?,?,?,?,?,?,?)',
            crypto.randomUUID(),
            id,
            g.en,
            g.ar,
            a.en,
            a.ar,
            fee(g.en, a.en)
          );
    });
  let n = 0;
  /** The stored fee and the total told to the shopper, or the refusal. A new phone each time: open orders per phone are limited. */
  const order = async (id: string, slug: string, area: string, street = '1 Test St') => {
    const phoneE164 = `+2010${String(20_000_000 + ++n)}`;
    const buyerKey = (await buyerKeyFor('ebda-suite-buyer-key-test-v1', phoneE164))!;
    const r = await bridge().createOrderFromChat(id, {
      items: [{ variantId: `${slug}-p1`, quantity: 1 }],
      buyer: { ...buyer, phoneE164, buyerKey },
      address: { area, street },
      paymentMethod: 'cod',
      idempotencyKey: `example-idem-area-${n}`,
    });
    if (!r.ok) return (r as { code?: string }).code;
    const [o] = await sql<{ shipping: number; total: number }>(
      id,
      'SELECT shipping, total FROM orders WHERE id = ?',
      r.value.orderId
    );
    expect(r.value.totalMinor).toBe(o!.total);
    expect(o!.total).toBe(10000 + o!.shipping);
    return o!.shipping;
  };
  const CAIRO = ['مدينة نصر', 'Nasr City', 'القاهرة', 'Cairo', 'مدينه  نصر', 'معادى'];
  const UNKNOWN = 'كفر غير معروف';

  it('fixture: two shops', async () => {
    await seedStore(D, 'shop-d', 100);
    await seedStore(E, 'shop-e', 100);
  });

  it('two prices: the price of the typed place in Arabic or English; an unknown place is refused and writes nothing', async () => {
    await price(D, g => (g === 'Cairo' ? 5050 : 8000));
    await price(E, () => 3000);
    for (const area of CAIRO) expect(await order(D, 'shop-d', area), area).toBe(5050);
    expect(await order(D, 'shop-d', 'سموحه')).toBe(8000);
    const before = await num(D, 'SELECT count(*) AS n FROM orders');
    expect(await order(D, 'shop-d', UNKNOWN)).toBe('AREA_NOT_DELIVERABLE');
    expect(await num(D, 'SELECT count(*) AS n FROM orders')).toBe(before);
    // the other shop's price, for the same words
    expect(await order(E, 'shop-e', 'مدينة نصر')).toBe(3000);
  });

  it('one price: that price for every place, also an unknown one; free delivery is 0', async () => {
    await price(E, () => 6000);
    for (const area of [...CAIRO, UNKNOWN]) expect(await order(E, 'shop-e', area), area).toBe(6000);
    await price(E, () => 0);
    for (const area of ['مدينة نصر', UNKNOWN]) expect(await order(E, 'shop-e', area), area).toBe(0);
  });

  it('an area the owner closed stays refused, in Arabic too', async () => {
    await price(E, () => 6000);
    await sql(E, "UPDATE shipping_area_rates SET is_active = 0 WHERE area = 'Maadi'");
    for (const area of ['المعادي', 'Maadi', UNKNOWN])
      expect(await order(E, 'shop-e', area), area).toBe('AREA_NOT_DELIVERABLE');
    expect(await order(E, 'shop-e', 'مدينة نصر')).toBe(6000);
  });

  // «المنيا» is a governorate and its capital, and a chat order does not say which
  const capitals = EGYPT_GOVERNORATES.filter(g => g.areas.some(a => a.en === g.en));
  const F = '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f';
  it('fixture: a shop for the names of 14 governorates and their capitals', async () => {
    expect(capitals).toHaveLength(14);
    await seedStore(F, 'shop-f', 100);
  });

  it.each(capitals.map(g => [g.en, g.ar]))(
    '%s / %s: refused when the capital costs less than the rest, one price when all of it has one',
    async (en, ar) => {
      await price(F, (g, a) => (g !== en ? 3000 : a === en ? 6000 : 9000));
      for (const area of [en, ar])
        expect(await order(F, 'shop-f', area), area).toBe('AREA_NOT_DELIVERABLE');
      await price(F, g => (g === en ? 7000 : 3000));
      for (const area of [en, ar]) expect(await order(F, 'shop-f', area), area).toBe(7000);
    }
  );

  it('«المنيا، ملوي» arrives as area and street: not the price of Minya city; «ملوي» alone has its own', async () => {
    await price(F, (g, a) => (g !== 'Minya' ? 3000 : a === 'Minya' ? 6000 : 9000));
    expect(await order(F, 'shop-f', 'المنيا', 'ملوي، شارع الجمهورية')).toBe('AREA_NOT_DELIVERABLE');
    expect(await order(F, 'shop-f', 'المنيا، ملوي')).toBe('AREA_NOT_DELIVERABLE');
    expect(await order(F, 'shop-f', 'ملوي')).toBe(9000);
  });

  it('short names of one city keep its price', async () => {
    await price(F, (_g, a) => (a === '6th of October City' ? 4000 : 8000));
    for (const area of ['6 أكتوبر', '6th of October'])
      expect(await order(F, 'shop-f', area), area).toBe(4000);
  });
});

describe('WA-RPC-8: replay completes the order (#616) and refusals are typed (#617)', () => {
  it('fixture: store C with an active and an archived product', async () => {
    await seedStore(C, 'shop-c', 20);
    await sql(
      C,
      "INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES ('shop-c-gone', ?, 'Old', 'old', 5000, 5, 'archived')",
      C
    );
  });

  it('#616: the payment step fails after the order committed; the retry with the same key completes payment row, buyer key and order/created', async () => {
    const b = bridge();
    const spy = vi
      .spyOn(PaymentService, 'recordCodPayment')
      .mockRejectedValueOnce(new Error('transient'));
    const before = sent.filter(x => x.name === 'order/created').length;
    await expect(b.createOrderFromChat(C, cod('example-idem-r616a'))).rejects.toThrow('transient');
    expect(await num(C, 'SELECT count(*) AS n FROM orders')).toBe(1); // the order committed
    expect(await num(C, 'SELECT count(*) AS n FROM payments')).toBe(0);
    expect(sent.filter(x => x.name === 'order/created').length).toBe(before); // nothing announced yet
    const r = await b.createOrderFromChat(C, cod('example-idem-r616a'));
    spy.mockRestore();
    expect(r).toMatchObject({ ok: true });
    expect(await num(C, 'SELECT count(*) AS n FROM orders')).toBe(1);
    expect(
      await num(
        C,
        "SELECT count(*) AS n FROM payments WHERE provider = 'cod' AND status = 'cod_pending'"
      )
    ).toBe(1);
    expect(
      (await sql<{ buyer_key: string }>(C, 'SELECT buyer_key FROM orders'))[0]!.buyer_key
    ).toBe(BK);
    expect(sent.filter(x => x.name === 'order/created').length).toBe(before + 1);
    // the buyer can now see it
    expect(await b.listCustomerOrders(C, BK, 5)).toMatchObject({
      ok: true,
      value: { items: [{ orderNumber: expect.any(String) }] },
    });
    // a further replay changes nothing (one order, one payment row, stamp is fill-only)
    await b.createOrderFromChat(C, cod('example-idem-r616a'));
    expect(await num(C, 'SELECT count(*) AS n FROM orders')).toBe(1);
    expect(await num(C, 'SELECT count(*) AS n FROM payments')).toBe(1);
  });

  it('row 3837: a chat order of a product that needs its own text is refused and writes nothing', async () => {
    await sql(
      C,
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status, personalisation) VALUES ('shop-c-text', ?, 'Named', 'named', 5000, 5, 'active', '{"enabled":true,"required":true,"label":"Name","labelAr":"الاسم","maxLength":12}')`,
      C
    );
    const before = await num(C, 'SELECT count(*) AS n FROM orders');
    const two = cod('example-idem-r3837', 'shop-c-text');
    two.items.unshift({ variantId: 'shop-c-p1', quantity: 1 });
    // two lines: only the one that lacks its text is named
    expect(await bridge().createOrderFromChat(C, two)).toMatchObject({
      ok: false,
      reason: 'invalid',
      code: 'PERSONALISATION_REQUIRED',
      needsText: ['shop-c-text'],
    });
    expect(await num(C, 'SELECT count(*) AS n FROM orders')).toBe(before);
    expect(await num(C, "SELECT inventory AS n FROM products WHERE id = 'shop-c-text'")).toBe(5);
    // the shop is shared: later tests list its active products
    await sql(C, "UPDATE products SET status = 'archived' WHERE id = 'shop-c-text'");
  });

  it('#616: a failed order/created send is not swallowed: it throws, and the retry sends it', async () => {
    const b = bridge();
    (globalThis as { __failSend?: boolean }).__failSend = true;
    const before = sent.filter(x => x.name === 'order/created').length;
    await expect(
      b.createOrderFromChat(C, cod('example-idem-r616b', 'shop-c-p1', 1, '+201112345678'))
    ).rejects.toThrow('queue down');
    expect(
      await b.createOrderFromChat(C, cod('example-idem-r616b', 'shop-c-p1', 1, '+201112345678'))
    ).toMatchObject({ ok: true });
    expect(sent.filter(x => x.name === 'order/created').length).toBe(before + 1);
  });

  it('#617: an archived product is a permanent out_of_stock with its id and code, not a throw', async () => {
    const r = await bridge().createOrderFromChat(C, cod('example-idem-r617a', 'shop-c-gone'));
    expect(r).toMatchObject({
      ok: false,
      reason: 'out_of_stock',
      outOfStock: ['shop-c-gone'],
      code: 'PRODUCT_UNAVAILABLE',
    });
  });

  it('BRIDGE-ACTIVE-1: only an active product reaches the bridge (getProducts and listCatalog); a draft or archived one is gone for the cart check and the event sync, and the order engine refuses it too', async () => {
    const T = Date.now();
    await sql(
      C,
      "INSERT INTO products (id, store_id, name, slug, price, inventory, status, has_variants, created_at, updated_at) VALUES ('shop-c-draft', ?1, 'Draft', 'draft', 7000, 5, 'draft', 0, ?2, ?2), ('shop-c-dv', ?1, 'Draft with variant', 'draft-v', 8000, 0, 'draft', 1, ?2, ?2), ('shop-c-arv', ?1, 'Archived with variant', 'arch-v', 8000, 0, 'archived', 1, ?2, ?2)",
      C,
      T
    );
    await sql(
      C,
      "INSERT INTO product_variants (id, product_id, title, price, inventory, is_active, created_at, updated_at) VALUES ('shop-c-dv-1', 'shop-c-dv', 'M', 8000, 5, 1, ?1, ?1), ('shop-c-arv-1', 'shop-c-arv', 'M', 8000, 5, 1, ?1, ?1)",
      T
    );
    const ids = [
      'shop-c-p1',
      'shop-c-gone',
      'shop-c-draft',
      'shop-c-dv-1',
      'shop-c-arv-1',
      'shop-c-dv',
    ];
    const got = await bridge().getProducts(C, ids);
    expect(got.ok && got.value.items.map(i => i.retailerId)).toEqual(['shop-c-p1']);
    const listed = await bridge().listCatalog(C, null, 100);
    expect(listed.ok && listed.value.items.map(i => i.retailerId)).toEqual(['shop-c-p1']);
    // the money path: the order engine itself refuses a draft (typed, nothing written)
    const r = await bridge().createOrderFromChat(C, cod('example-idem-active1', 'shop-c-draft'));
    expect(r).toMatchObject({ ok: false, reason: 'out_of_stock', code: 'PRODUCT_UNAVAILABLE' });
  });

  it('#617: the same key with different lines is a typed invalid (IDEMPOTENCY_CONFLICT), not retried forever', async () => {
    const b = bridge();
    await b.createOrderFromChat(C, cod('example-idem-r617b', 'shop-c-p1', 1, '+201212345678'));
    const r = await b.createOrderFromChat(
      C,
      cod('example-idem-r617b', 'shop-c-p1', 2, '+201212345678')
    );
    expect(r).toMatchObject({ ok: false, reason: 'invalid', code: 'IDEMPOTENCY_CONFLICT' });
  });

  it('#617: a phone with too many open COD orders is a typed invalid (TOO_MANY_OPEN_ORDERS)', async () => {
    const b = bridge();
    const phone = '+201512345678';
    const answers = [] as unknown[];
    for (let i = 0; i < 6; i++)
      answers.push(
        await b.createOrderFromChat(C, cod(`example-idem-r617c${i}`, 'shop-c-p1', 1, phone))
      );
    expect(
      answers.some(
        a =>
          (a as { code?: string }).code === 'TOO_MANY_OPEN_ORDERS' &&
          (a as { reason: string }).reason === 'invalid'
      )
    ).toBe(true);
  });

  it('#617: refusalOf classifies every engine code; transient and unknown errors are NOT refusals', () => {
    for (const code of [
      'OUT_OF_STOCK',
      'PRODUCT_UNAVAILABLE',
      'VARIANT_UNAVAILABLE',
      'VARIANT_INACTIVE',
    ])
      expect(refusalOf({ code, message: 'm' }, ['v1']), code).toMatchObject({
        reason: 'out_of_stock',
        outOfStock: ['v1'],
        code,
      });
    for (const code of [
      'MIN_ORDER_NOT_MET',
      'TOO_MANY_OPEN_ORDERS',
      'IDEMPOTENCY_CONFLICT',
      'VARIANT_REQUIRED',
      'COUPON_INVALID',
      'INSUFFICIENT_WALLET',
      'GOLD_PRICE_DRIFT',
      'GOLD_PREPAID_REQUIRED',
      'TOTAL_TOO_LARGE',
    ])
      expect(refusalOf({ code, message: 'm' }, ['v1']), code).toMatchObject({
        reason: 'invalid',
        code,
      });
    expect(refusalOf({ code: 'SOMETHING_NEW', statusCode: 409, message: 'm' }, [])).toMatchObject({
      reason: 'invalid',
      code: 'SOMETHING_NEW',
    });
    expect(refusalOf({ code: 'DB_BUSY', statusCode: 503, message: 'm' }, [])).toBeNull();
    // #662: a pricing invariant breach (status 500) is a bug, not a refusal; any listed code carrying a 5xx is not a refusal
    expect(refusalOf({ code: 'NEGATIVE_TOTAL', status: 500, message: 'm' }, [])).toBeNull();
    expect(refusalOf({ code: 'BAD_ARGS', status: 500, message: 'm' }, [])).toBeNull();
    expect(refusalOf({ code: 'OUT_OF_STOCK', status: 500, message: 'm' }, ['v1'])).toBeNull();
    expect(refusalOf(new Error('boom'), [])).toBeNull();
  });
});
