import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';

// INFRA-CF-1 PR D2b-2 (Ruling CF-ORDERS-1): order operations on real workerd. The DO is single threaded, so stock, coupon,
// wallet and hold-cap checks and their writes are one step: concurrent orders can never oversell, pass a coupon limit,
// drive a wallet negative or exceed the hold cap, with NO row lock and no advisory lock.
const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
const stubFor = (name: string) => e.STORE_DO.get(e.STORE_DO.idFromName(name));
type Answer =
  | { ok: true; json: string }
  | { ok: false; code: string; status: number; meta?: Record<string, unknown> };
const op = async (
  stub: ReturnType<typeof stubFor>,
  store: string,
  name: string,
  args: object,
  key?: string
) => (await stub.moneyOp(store, name, encodeRpc(args), key)) as Answer;
const order = (over: object = {}) => ({
  lines: [{ productId: 'p1', quantity: 1 }],
  shippingAddress: { name: 'A' },
  ...over,
});
const num = (stub: ReturnType<typeof stubFor>, sql: string) =>
  runInDurableObject(stub, (_i, s) => s.storage.sql.exec(sql).one().n as number);
const codes = (a: Answer[]) =>
  a.reduce<Record<string, number>>((m, x) => {
    const k = x.ok ? 'ok' : x.code;
    m[k] = (m[k] ?? 0) + 1;
    return m;
  }, {});

async function seed(store: string, stock: number, extra = '') {
  const stub = stubFor(store);
  await op(stub, store, 'cancel', { orderId: 'nope' }); // binds the store (a refusal, nothing written)
  await runInDurableObject(stub, (_i, s) => {
    // a DO store always has its profile row; an order's sale document reads the seller from it (Ruling CF-R2-1)
    s.storage.sql.exec(
      `INSERT INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Shop', ?, 'owner')`,
      store,
      store
    );
    s.storage.sql.exec(
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES ('p1', ?, 'Widget', 'widget', 1000, ?, 'active')`,
      store,
      stock
    );
    if (extra) for (const q of extra.split(';;')) s.storage.sql.exec(q.replaceAll('$S', store));
  });
  return stub;
}

describe('StoreDO.moneyOp orders', () => {
  it('refuses a stale checkout for an archived product without writing an order or taking stock', async () => {
    const store = 'ord-archived';
    const stub = await seed(store, 5, "UPDATE products SET status = 'archived' WHERE id = 'p1'");

    const answer = await op(stub, store, 'createOrder', order());
    expect(answer).toMatchObject({
      ok: false,
      status: 409,
      code: 'PRODUCT_UNAVAILABLE',
    });
    // the answer carries the refused ids as an array, which is the shape the checkout marks lines with
    // (repo-factory turns `meta` into AppError.details, and translateDoRefusal keeps it for this code)
    expect(
      answer.ok ? undefined : ((answer.meta as { productIds?: string[] })?.productIds ?? [])
    ).toEqual(['p1']);
    expect(await num(stub, `SELECT count(*) AS n FROM orders`)).toBe(0);
    expect(await num(stub, `SELECT inventory AS n FROM products WHERE id = 'p1'`)).toBe(5);
  });

  it('60 concurrent orders for the last 25 items: exactly 25 succeed, stock ends at 0, one ledger row each', async () => {
    const stub = await seed('ord-stock', 25);
    const answers = await Promise.all(
      Array.from({ length: 60 }, () => op(stub, 'ord-stock', 'createOrder', order()))
    );
    expect(codes(answers)).toEqual({ ok: 25, OUT_OF_STOCK: 35 });
    expect(await num(stub, `SELECT inventory AS n FROM products`)).toBe(0);
    expect(await num(stub, `SELECT count(*) AS n FROM orders`)).toBe(25);
    expect(await num(stub, `SELECT count(*) AS n FROM inventory_history`)).toBe(25);
  });

  it('inventory 1, 20 concurrent orders: exactly one wins, the count floors at 0, never negative', async () => {
    // The Postgres file raced 20 concurrent decrements against a single unit; the DO does the check and the write in one
    // step, so the same race must leave one order and a floor at zero.
    const store = 'ord-last-unit';
    const stub = await seed(store, 1);
    const answers = await Promise.all(
      Array.from({ length: 20 }, () => op(stub, store, 'createOrder', order()))
    );
    expect(codes(answers)).toEqual({ ok: 1, OUT_OF_STOCK: 19 });
    expect(await num(stub, `SELECT inventory AS n FROM products`)).toBe(0);
    expect(await num(stub, `SELECT count(*) AS n FROM orders`)).toBe(1);
    expect(await num(stub, `SELECT count(*) AS n FROM inventory_history`)).toBe(1);
  });

  it('a coupon with 7 uses left, 40 concurrent orders: exactly 7 get it, usage_count never exceeds the limit', async () => {
    const stub = await seed(
      'ord-coupon',
      100,
      `INSERT INTO coupons (id, store_id, code, name, type, value, usage_limit, scope_product_ids, scope_category_ids) VALUES ('c1', '$S', 'SEVEN', 'x', 'fixed', 100, 7, '[]', '[]')`
    );
    const answers = await Promise.all(
      Array.from({ length: 40 }, () =>
        op(stub, 'ord-coupon', 'createOrder', order({ couponCode: 'SEVEN' }))
      )
    );
    expect(codes(answers)).toEqual({ ok: 7, COUPON_EXHAUSTED: 33 });
    expect(await num(stub, `SELECT usage_count AS n FROM coupons`)).toBe(7);
    // the refused orders took no stock
    expect(await num(stub, `SELECT inventory AS n FROM products`)).toBe(93);
  });

  it('wallet of 5000 against 30 concurrent orders of 1000: 5 are paid from it, the balance ends at 0, never negative', async () => {
    const stub = await seed(
      'ord-wallet',
      100,
      `INSERT INTO customers (id, store_id, first_name, last_name, user_id) VALUES ('crm-cust', '$S', 'A', 'B', 'cust');;INSERT INTO customer_wallets (id, store_id, customer_id, balance) VALUES ('w1', '$S', 'cust', 5000)`
    );
    const answers = await Promise.all(
      Array.from({ length: 30 }, () =>
        op(
          stub,
          'ord-wallet',
          'createOrder',
          order({ customerId: 'cust', walletAmount: 1000, paymentMethod: 'card' })
        )
      )
    );
    expect(codes(answers)).toEqual({ ok: 5, INSUFFICIENT_WALLET: 25 });
    expect(await num(stub, `SELECT balance AS n FROM customer_wallets`)).toBe(0);
    expect(await num(stub, `SELECT count(*) AS n FROM wallet_transactions`)).toBe(5);
    expect(await num(stub, `SELECT count(*) AS n FROM orders WHERE payment_status = 'paid'`)).toBe(
      5
    );
  });

  it('hold cap 2 per phone, 20 concurrent COD orders: exactly 2 hold stock', async () => {
    const stub = await seed('ord-hold', 50);
    const answers = await Promise.all(
      Array.from({ length: 20 }, () =>
        op(
          stub,
          'ord-hold',
          'createOrder',
          order({
            paymentMethod: 'cod',
            shippingAddress: { phone: '01012345678' },
            holdCaps: { manual: 2 },
          })
        )
      )
    );
    expect(codes(answers)).toEqual({ ok: 2, TOO_MANY_OPEN_ORDERS: 18 });
    expect(await num(stub, `SELECT inventory AS n FROM products`)).toBe(48);
  });

  it('one phone in two spellings is one shopper: for the hold cap and for a coupon limited per customer', async () => {
    const place = (stub: ReturnType<typeof stubFor>, store: string, phone: string, over = {}) =>
      op(
        stub,
        store,
        'createOrder',
        order({
          paymentMethod: 'cod',
          shippingAddress: { phone },
          holdCaps: { manual: 1 },
          ...over,
        })
      );
    const stub = await seed('ord-spelling', 50);
    const cap = [
      await place(stub, 'ord-spelling', '00442079460958'),
      await place(stub, 'ord-spelling', '+442079460958'),
      await place(stub, 'ord-spelling', '+442079460959'),
    ];
    expect(cap.map(a => (a.ok ? 'ok' : a.code))).toEqual(['ok', 'TOO_MANY_OPEN_ORDERS', 'ok']);

    const couponShop = await seed(
      'ord-spelling-coupon',
      50,
      `INSERT INTO coupons (id, store_id, code, name, type, value, usage_limit_per_user, scope_product_ids, scope_category_ids) VALUES ('c1', '$S', 'ONCE', 'x', 'fixed', 100, 1, '[]', '[]')`
    );
    const once = { couponCode: 'ONCE', holdCaps: { manual: 9 } };
    const coupon = [
      await place(couponShop, 'ord-spelling-coupon', '00442079460958', once),
      await place(couponShop, 'ord-spelling-coupon', '+442079460958', once),
      await place(couponShop, 'ord-spelling-coupon', '+442079460959', once),
    ];
    expect(coupon.map(a => (a.ok ? 'ok' : a.code))).toEqual(['ok', 'COUPON_USER_LIMIT', 'ok']);
  });

  it('12 concurrent redemptions by ONE guest, the phone in three spellings: exactly one wins', async () => {
    // The Postgres file raced 12 concurrent redemptions against a per-customer limit; on the DO the same race
    // must still land on one order, because the count and the write are one step inside the DO.
    const store = 'ord-coupon-race';
    const stub = await seed(
      store,
      50,
      `INSERT INTO coupons (id, store_id, code, name, type, value, usage_limit_per_user, scope_product_ids, scope_category_ids) VALUES ('c1', '$S', 'ONCE', 'x', 'fixed', 100, 1, '[]', '[]')`
    );
    // Egyptian spellings, which is what phoneVariants covers: +20..., 20... and the local 0... are one number
    // (a foreign number's local form is not, by design - see phoneVariants in packages/shared/src/region).
    const spellings = ['+201012345678', '201012345678', '01012345678'];
    const answers = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        op(
          stub,
          store,
          'createOrder',
          order({
            paymentMethod: 'cod',
            couponCode: 'ONCE',
            shippingAddress: { phone: spellings[i % spellings.length] },
            holdCaps: { manual: 99 },
          })
        )
      )
    );
    expect(codes(answers)).toEqual({ ok: 1, COUPON_USER_LIMIT: 11 });
    expect(await num(stub, `SELECT count(*) AS n FROM orders WHERE coupon_code = 'ONCE'`)).toBe(1);
    expect(await num(stub, `SELECT usage_count AS n FROM coupons`)).toBe(1);
  });

  // M11 (register row 1083): the remaining cases of the Postgres coupon-per-customer-limit file
  it('a coupon limited per customer: a different guest is allowed, a cancelled order frees the use, no contact at all is refused', async () => {
    const store = 'ord-coupon-guest';
    const stub = await seed(
      store,
      50,
      `INSERT INTO coupons (id, store_id, code, name, type, value, usage_limit_per_user, scope_product_ids, scope_category_ids) VALUES ('c1', '$S', 'ONCE', 'x', 'fixed', 100, 1, '[]', '[]')`
    );
    const place = (phone: string | undefined) =>
      op(
        stub,
        store,
        'createOrder',
        order({
          paymentMethod: 'cod',
          couponCode: 'ONCE',
          shippingAddress: phone ? { phone } : { name: 'A' },
          holdCaps: { manual: 9 },
        })
      );
    const first = await place('+201099998888');
    expect(first.ok).toBe(true);
    expect((await place('+201099998888')).ok).toBe(false); // the same guest is over the limit
    expect((await place('+201011112222')).ok).toBe(true); // a different guest is not
    const orderId = decodeRpc<{ orderId: string }>((first as { json: string }).json).orderId;
    expect((await op(stub, store, 'cancel', { orderId })).ok).toBe(true);
    expect((await place('+201099998888')).ok).toBe(true); // the cancelled order no longer counts
    const none = await place(undefined);
    expect(none.ok ? 'ok' : none.code).toBe('COUPON_NEEDS_CONTACT');
  });

  it('20 concurrent calls with one key create one order; a cancel racing 20 cancels restores the stock once', async () => {
    const stub = await seed('ord-key', 10);
    const first = await Promise.all(
      Array.from({ length: 20 }, () =>
        op(
          stub,
          'ord-key',
          'createOrder',
          order({ lines: [{ productId: 'p1', quantity: 2 }] }),
          'order:key-0001'
        )
      )
    );
    expect(new Set(first.map(a => (a as { json: string }).json)).size).toBe(1);
    expect(await num(stub, `SELECT count(*) AS n FROM orders`)).toBe(1);
    expect(await num(stub, `SELECT inventory AS n FROM products`)).toBe(8);
    const id = decodeRpc<{ orderId: string }>((first[0] as { json: string }).json).orderId;
    const cancels = await Promise.all(
      Array.from({ length: 20 }, () => op(stub, 'ord-key', 'cancel', { orderId: id }))
    );
    expect(cancels.every(a => a.ok)).toBe(true);
    expect(await num(stub, `SELECT inventory AS n FROM products`)).toBe(10);
    expect(
      await num(stub, `SELECT count(*) AS n FROM inventory_history WHERE type = 'return_stock'`)
    ).toBe(1);
  });

  it('a confirm racing an expiry: one wins, stock is only given back when the expiry wins', async () => {
    const stub = await seed('ord-race', 5);
    const placed = decodeRpc<{ orderId: string; total: number }>(
      (
        (await op(stub, 'ord-race', 'createOrder', order({ paymentMethod: 'instapay' }))) as {
          json: string;
        }
      ).json
    );
    await runInDurableObject(stub, (_i, s) => {
      s.storage.sql.exec(
        `UPDATE orders SET status = 'awaiting_payment_confirmation', payment_confirmation_expires_at = ? WHERE id = ?`,
        Date.now() - 1000,
        placed.orderId
      );
      s.storage.sql.exec(
        `INSERT INTO payments (id, order_id, provider, status, amount, currency, metadata, created_at, updated_at) VALUES ('pay1', ?, 'instapay', 'pending', ?, 'EGP', '{}', 1, 1)`,
        placed.orderId,
        placed.total
      );
    });
    const answers = await Promise.all([
      ...Array.from({ length: 10 }, () =>
        op(stub, 'ord-race', 'expireHold', { orderId: placed.orderId })
      ),
      ...Array.from({ length: 10 }, () =>
        op(stub, 'ord-race', 'confirmPayment', { orderId: placed.orderId, proofSubmitted: true })
      ),
    ]);
    const status = await runInDurableObject(
      stub,
      (_i, s) => s.storage.sql.exec(`SELECT status FROM orders`).one().status as string
    );
    const stock = await num(stub, `SELECT inventory AS n FROM products`);
    expect(['cancelled', 'confirmed']).toContain(status);
    expect(stock).toBe(status === 'cancelled' ? 5 : 4);
    expect(answers.length).toBe(20);
  });

  // PR R2 (Ruling CF-R2-1, closes CF-ORDERS-CART-1): the cart rows live on this DO and the claim is one section
  it('40 concurrent submits of one cart create exactly one order (the cart rows claimed with the order, no row lock)', async () => {
    const stub = await seed(
      'ord-cart',
      100,
      `INSERT INTO carts (id, store_id, session_id) VALUES ('cart-1', '$S', 'sess');;INSERT INTO cart_items (id, cart_id, product_id, quantity) VALUES ('ci1', 'cart-1', 'p1', 1)`
    );
    const answers = await Promise.all(
      Array.from({ length: 40 }, () =>
        op(stub, 'ord-cart', 'createOrder', order({ cart: { id: 'cart-1' } }))
      )
    );
    expect(codes(answers)).toEqual({ ok: 1, CART_CHANGED: 39 });
    expect(await num(stub, `SELECT count(*) AS n FROM orders`)).toBe(1);
    expect(await num(stub, `SELECT count(*) AS n FROM cart_items`)).toBe(0);
    expect(await num(stub, `SELECT inventory AS n FROM products`)).toBe(99);
    await runInDurableObject(stub, (_i, s) => {
      s.storage.sql.exec(
        `INSERT INTO cart_items (id, cart_id, product_id, quantity) VALUES ('ci2', 'cart-1', 'p1', 1)`
      );
    });
    const again = await op(stub, 'ord-cart', 'createOrder', order({ cart: { id: 'cart-1' } }));
    expect(again.ok).toBe(true); // a refilled cart is a new purchase
  });

  // M11 (register row 1083): the remaining cases of the Postgres order-checkout-idempotency file, on the DO
  describe('checkout idempotency and the cart claim', () => {
    const cartSql = (qty: number) =>
      `INSERT INTO carts (id, store_id, session_id) VALUES ('cart-1', '$S', 'sess');;INSERT INTO cart_items (id, cart_id, product_id, quantity) VALUES ('ci1', 'cart-1', 'p1', ${qty})`;
    const KEY = 'order:key-idem-0001';
    const ordersIn = (stub: ReturnType<typeof stubFor>) =>
      num(stub, `SELECT count(*) AS n FROM orders`);
    const stockIn = (stub: ReturnType<typeof stubFor>) =>
      num(stub, `SELECT inventory AS n FROM products`);

    // The checkout key travels INSIDE the order arguments, as OrderService.createOnDo sends it. The op-level key of `moneyOp` is a
    // different marker (IDEMPOTENCY_KEY_REUSED) that the checkout never uses, so it must not stand in for it here.
    const keyed = (store: string, stub: ReturnType<typeof stubFor>, quantity: number) =>
      op(
        stub,
        store,
        'createOrder',
        order({ lines: [{ productId: 'p1', quantity }], idempotencyKey: KEY })
      );
    const placedOf = (a: Answer) => {
      if (!a.ok) throw new Error(`refused ${a.code}`);
      return decodeRpc<{ orderId: string; replayed?: boolean }>(a.json);
    };

    it('a retry of the SAME key whose LINES changed is IDEMPOTENCY_CONFLICT, not the first order; the identical request is a clean replay', async () => {
      const stub = await seed('idem-changed', 50);
      const first = placedOf(await keyed('idem-changed', stub, 1));
      const changed = await keyed('idem-changed', stub, 2);
      expect(changed.ok ? 'ok' : changed.code).toBe('IDEMPOTENCY_CONFLICT');
      const replay = placedOf(await keyed('idem-changed', stub, 1));
      expect(replay).toMatchObject({ orderId: first.orderId, replayed: true });
      expect(await ordersIn(stub)).toBe(1);
      expect(await stockIn(stub)).toBe(49);
    });

    it('a later retry with the same key, after the cart was claimed, returns the first order and changes nothing', async () => {
      const stub = await seed('idem-later', 50, cartSql(1));
      const place = () =>
        op(
          stub,
          'idem-later',
          'createOrder',
          order({ cart: { id: 'cart-1' }, idempotencyKey: KEY })
        );
      const first = placedOf(await place());
      const again = placedOf(await place()); // the cart is empty now: the key answers, not CART_CHANGED
      expect(again).toMatchObject({ orderId: first.orderId, replayed: true });
      expect(await ordersIn(stub)).toBe(1);
      expect(await stockIn(stub)).toBe(49);
    });

    it('concurrent submits of one cart with the SAME key all get the SAME order; one decrement', async () => {
      const stub = await seed('idem-together', 50, cartSql(1));
      const answers = await Promise.all(
        Array.from({ length: 3 }, () =>
          op(
            stub,
            'idem-together',
            'createOrder',
            order({ cart: { id: 'cart-1' }, idempotencyKey: KEY })
          )
        )
      );
      expect(new Set(answers.map(a => placedOf(a).orderId)).size).toBe(1);
      expect(await ordersIn(stub)).toBe(1);
      expect(await stockIn(stub)).toBe(49);
    });

    it('a cart whose LINES changed under the same count (x1 became x5) is CART_CHANGED: nothing created, nothing eaten', async () => {
      const stub = await seed('idem-lines', 50, cartSql(5));
      const stale = await op(
        stub,
        'idem-lines',
        'createOrder',
        order({ cart: { id: 'cart-1' }, lines: [{ productId: 'p1', quantity: 1 }] })
      );
      expect(stale.ok ? 'ok' : stale.code).toBe('CART_CHANGED');
      expect(await ordersIn(stub)).toBe(0);
      expect(await stockIn(stub)).toBe(50);
      expect(await num(stub, `SELECT count(*) AS n FROM cart_items`)).toBe(1);
    });

    it('a request that FAILED leaves the cart claimable: nothing was lost, a retry with a fitting quantity succeeds', async () => {
      const stub = await seed('idem-failed', 100, cartSql(500));
      const failed = await op(
        stub,
        'idem-failed',
        'createOrder',
        order({ cart: { id: 'cart-1' }, lines: [{ productId: 'p1', quantity: 500 }] })
      );
      expect(failed.ok).toBe(false);
      expect(await num(stub, `SELECT count(*) AS n FROM cart_items`)).toBe(1);
      expect(await ordersIn(stub)).toBe(0);
      await runInDurableObject(stub, (_i, s) => {
        s.storage.sql.exec(`UPDATE cart_items SET quantity = 1 WHERE cart_id = 'cart-1'`);
      });
      const ok = await op(stub, 'idem-failed', 'createOrder', order({ cart: { id: 'cart-1' } }));
      expect(ok.ok).toBe(true);
    });
  });

  // M11 (register row 1083): the cases of the Postgres stock-hold-cap file, on the DO (open unpaid orders per phone, email, IP)
  describe('open unpaid order cap (stock-hold abuse)', () => {
    const hold = (
      stub: ReturnType<typeof stubFor>,
      store: string,
      address: Record<string, unknown>,
      over: object = {}
    ) =>
      op(
        stub,
        store,
        'createOrder',
        order({ paymentMethod: 'cod', shippingAddress: { name: 'A', ...address }, ...over })
      );
    const result = (a: Answer) => (a.ok ? 'ok' : a.code);
    const TOO_MANY = 'TOO_MANY_OPEN_ORDERS';

    it('the 3rd open COD hold from the SAME phone is refused (default cap 2); the first two succeed', async () => {
      const stub = await seed('hold-phone', 100);
      const phone = '+201055500001';
      const r = [];
      for (let i = 0; i < 3; i++) r.push(result(await hold(stub, 'hold-phone', { phone })));
      expect(r).toEqual(['ok', 'ok', TOO_MANY]);
      expect(await num(stub, `SELECT inventory AS n FROM products`)).toBe(98);
    });

    it('the 3rd open InstaPay hold from the SAME email is refused, however the address is cased or padded', async () => {
      const stub = await seed('hold-email', 100);
      const r = [];
      for (const email of ['Mona@Example.com', ' mona@example.com ', 'MONA@EXAMPLE.COM'])
        r.push(result(await hold(stub, 'hold-email', { email }, { paymentMethod: 'instapay' })));
      expect(r).toEqual(['ok', 'ok', TOO_MANY]);
    });

    it('the 3rd open COD hold from the SAME checkout IP is refused once the IP cap is reached, with no phone or email', async () => {
      const stub = await seed('hold-ip', 100);
      const r = [];
      for (let i = 0; i < 3; i++)
        r.push(
          result(
            await hold(stub, 'hold-ip', {}, { checkoutIp: '203.0.113.7', holdCaps: { ip: 2 } })
          )
        );
      expect(r).toEqual(['ok', 'ok', TOO_MANY]);
    });

    it('eight distinct contacts on one shared IP are allowed, the ninth is refused (ceiling set to 8; QA-HOLDS-1)', async () => {
      const stub = await seed('hold-cgnat', 100);
      const r = [];
      for (let i = 0; i < 9; i++)
        r.push(
          result(
            await hold(
              stub,
              'hold-cgnat',
              { phone: `+20105550010${i}` },
              { checkoutIp: '100.64.0.9', holdCaps: { ip: 8 } }
            )
          )
        );
      expect(r.slice(0, 8).every(x => x === 'ok')).toBe(true);
      expect(r[8]).toBe(TOO_MANY);
    });

    it('a gateway-labelled hold counts against the looser cap of 5: five succeed, the sixth is refused; an invented label gets no way around it', async () => {
      for (const method of ['paymob', 'made-up-label']) {
        const store = `hold-gw-${method}`;
        const stub = await seed(store, 100);
        const r = [];
        for (let i = 0; i < 6; i++)
          r.push(
            result(await hold(stub, store, { phone: '+201055500020' }, { paymentMethod: method }))
          );
        expect(r).toEqual(['ok', 'ok', 'ok', 'ok', 'ok', TOO_MANY]);
      }
    });

    it('the same signals in ANOTHER store are a separate budget (tenant isolation of the cap)', async () => {
      const a = await seed('hold-tenant-a', 100);
      const b = await seed('hold-tenant-b', 100);
      const phone = '+201055500040';
      await hold(a, 'hold-tenant-a', { phone });
      await hold(a, 'hold-tenant-a', { phone });
      expect(result(await hold(a, 'hold-tenant-a', { phone }))).toBe(TOO_MANY);
      expect(result(await hold(b, 'hold-tenant-b', { phone }))).toBe('ok');
    });

    it('a configured lower cap applies (manual: 1), and a normal customer with one or two legitimate orders is never blocked', async () => {
      const stub = await seed('hold-config', 100);
      const phone = '+201055500030';
      expect(result(await hold(stub, 'hold-config', { phone }, { holdCaps: { manual: 1 } }))).toBe(
        'ok'
      );
      expect(result(await hold(stub, 'hold-config', { phone }, { holdCaps: { manual: 1 } }))).toBe(
        TOO_MANY
      );
      const normal = await seed('hold-normal', 100);
      const first = await hold(normal, 'hold-normal', { phone: '+201055500031' });
      const second = await hold(normal, 'hold-normal', { phone: '+201055500031' });
      expect([result(first), result(second)]).toEqual(['ok', 'ok']);
    });
  });

  // PR R2 (Ruling CF-R2-1): GAPLESS fiscal numbering
  it('80 concurrent orders get 80 consecutive receipt numbers: no gap, no duplicate, the failed ones burn none', async () => {
    const stub = await seed('fiscal-gapless', 60);
    const answers = await Promise.all(
      Array.from({ length: 80 }, () => op(stub, 'fiscal-gapless', 'createOrder', order()))
    );
    expect(codes(answers)).toEqual({ ok: 60, OUT_OF_STOCK: 20 }); // 20 are refused after the numbers were being taken
    const serials = await runInDurableObject(stub, (_i, s) =>
      s.storage.sql
        .exec(`SELECT serial FROM fiscal_documents WHERE doc_type = 'receipt' ORDER BY serial`)
        .toArray()
        .map(r => r.serial as number)
    );
    expect(serials).toEqual(Array.from({ length: 60 }, (_, i) => i + 1));
    expect(
      await num(
        stub,
        `SELECT last_serial AS n FROM fiscal_document_counters WHERE doc_type = 'receipt'`
      )
    ).toBe(60);
    expect(await num(stub, `SELECT count(DISTINCT number) AS n FROM fiscal_documents`)).toBe(60);
    expect(await num(stub, `SELECT count(*) AS n FROM orders`)).toBe(60);
  });

  it('concurrent orders interleaved with cancels and refunds keep every series gapless (RCT, CRN, RFR)', async () => {
    const stub = await seed('fiscal-mixed', 100);
    const placed = (
      await Promise.all(
        Array.from({ length: 30 }, () => op(stub, 'fiscal-mixed', 'createOrder', order()))
      )
    ).map(a => decodeRpc<{ orderId: string }>((a as { json: string }).json).orderId);
    // half the orders are cancelled (unpaid: the sale document is cancelled, keeping its number) while 30 more are placed and
    // 15 partial credit notes are issued, all racing
    const racing = await Promise.all([
      ...placed.slice(0, 15).map(id => op(stub, 'fiscal-mixed', 'cancel', { orderId: id })),
      ...Array.from({ length: 30 }, () => op(stub, 'fiscal-mixed', 'createOrder', order())),
      ...placed.slice(15, 30).map((id, i) =>
        op(stub, 'fiscal-mixed', 'fiscalRefund', {
          orderId: id,
          refundRef: `refund:${i}`,
          amount: 100,
        })
      ),
    ]);
    expect(racing.every(a => a.ok)).toBe(true);
    for (const [type, expected] of [
      ['receipt', 60],
      ['refund_receipt', 15],
    ] as const) {
      const serials = await runInDurableObject(stub, (_i, s) =>
        s.storage.sql
          .exec(`SELECT serial FROM fiscal_documents WHERE doc_type = ? ORDER BY serial`, type)
          .toArray()
          .map(r => r.serial as number)
      );
      expect(serials).toEqual(Array.from({ length: expected }, (_, i) => i + 1));
    }
    expect(
      await num(stub, `SELECT count(*) AS n FROM fiscal_documents WHERE status = 'cancelled'`)
    ).toBe(15);
  });

  it('30 concurrent deliveries of one COD order settle the payment once and write one event', async () => {
    const stub = await seed('ord-deliver', 5);
    const first = await op(stub, 'ord-deliver', 'createOrder', order({ paymentMethod: 'cod' }));
    if (!first.ok) throw new Error('seed order refused');
    const placed = decodeRpc<{ orderId: string; total: number }>(first.json);
    await op(stub, 'ord-deliver', 'paymentCreate', {
      orderId: placed.orderId,
      provider: 'cod',
      amount: placed.total,
    });
    const answers = await Promise.all(
      Array.from({ length: 30 }, () =>
        op(stub, 'ord-deliver', 'orderStatus', { orderId: placed.orderId, status: 'delivered' })
      )
    );
    expect(answers.every(a => a.ok)).toBe(true);
    expect(
      await num(stub, `SELECT count(*) AS n FROM payment_events WHERE event_type = 'status_change'`)
    ).toBe(1);
    expect(await num(stub, `SELECT count(*) AS n FROM payments WHERE status = 'completed'`)).toBe(
      1
    );
  });
});
