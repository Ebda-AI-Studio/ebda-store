/// <reference types="@cloudflare/vitest-pool-workers/types" />
import { env } from 'cloudflare:workers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { computeOrderAmounts, EGYPT_GOVERNORATES, orderSumLines } from '@ebda/shared';
import { doAuthOp } from './do-read';
import { accessToken, authState } from './helpers';
import { bootstrapMerchant, call, type Merchant } from './merchant-fixture';

const e = env as unknown as {
  PLATFORM_DB: { prepare(sql: string): { bind(...v: unknown[]): { run(): Promise<unknown> } } };
  STORE_DO: {
    idFromName(n: string): unknown;
    get(id: unknown): {
      mutate(storeId: string, w: unknown): Promise<{ ok: boolean }>;
      fetch(url: string, init: RequestInit): Promise<Response>;
    };
  };
};

// The delivery price on the product page and in the cart (GET /stores/public/:id/shipping/summary) against what the checkout
// quotes (POST .../shipping/calculate) and what a real order charges (POST /public/orders), on the built Worker + StoreDO.
let shop: Merchant;
let unset: Merchant;
let productId: string;
const PRICE = 30_000;

type Price = { fee: number; freeOver?: number };
/** Every area of Egypt: `price` says what it costs, null closes it. Writes over whatever the fixture set. */
const setPrices = async (price: (governorate: string, area: string) => Price | null) => {
  const rates = EGYPT_GOVERNORATES.flatMap(g =>
    g.areas.map(a => {
      const p = price(g.en, a.en);
      return {
        country: 'Egypt',
        countryAr: 'مصر',
        governorate: g.en,
        governorateAr: g.ar,
        area: a.en,
        areaAr: a.ar,
        deliveryFee: p?.fee ?? 0,
        freeShippingThreshold: p?.freeOver ?? null,
        isActive: p !== null,
      };
    })
  );
  const put = await call(`/stores/${shop.storeId}/shipping/area-rates/bulk`, {
    method: 'PUT',
    token: shop.token,
    body: { rates },
  });
  expect(put.status, put.text).toBe(200);
};
const summary = async (storeId: string, query: Record<string, string> = {}) => {
  const res = await call(
    `/stores/public/${storeId}/shipping/summary?${new URLSearchParams(query).toString()}`
  );
  expect(res.status, res.text).toBe(200);
  return res.json.data;
};
const quote = async (governorate: string, area: string, orderTotal: number) =>
  (
    await call(`/stores/public/${shop.storeId}/shipping/calculate`, {
      method: 'POST',
      body: { governorate, area, orderTotal },
    })
  ).json.data;

let session = 0;
/** A shopper's own checkout: cart line, then POST /public/orders. Returns the delivery fee on the order. */
async function orderFee(governorate: string, area: string, quantity: number): Promise<number> {
  const id = await placeOrder(governorate, area, quantity);
  const read = await call(`/stores/${shop.storeId}/orders/${id}`, { token: shop.token });
  expect(read.status, read.text).toBe(200);
  return (read.json.data.order ?? read.json.data).shipping;
}

async function placeOrder(
  governorate: string,
  area: string,
  quantity: number,
  extra: Record<string, unknown> = {},
  token?: string
): Promise<string> {
  const headers = {
    'x-store-id': shop.storeId,
    'x-session-id': `sess-delivery-summary-${++session}`,
  };
  const add = await call('/public/cart/items', {
    method: 'POST',
    token,
    headers,
    body: { productId, quantity },
  });
  expect(add.status, add.text).toBeLessThan(300);
  const res = await call('/public/orders', {
    method: 'POST',
    token,
    headers,
    body: {
      paymentMethod: 'cod',
      ...extra,
      shippingAddress: {
        firstName: 'Nour',
        lastName: 'Buyer',
        address1: '1 Test St',
        governorate,
        area,
        city: area,
        phone: `0101234${String(5000 + session)}`,
        country: 'EG',
      },
    },
  });
  expect(res.status, res.text).toBeLessThan(300);
  return res.json.data.order?.id ?? res.json.data.id;
}

/** The order as the thank-you page reads it: the shopper's own route, as a guest or signed in. */
async function receiptOrder(id: string, token?: string) {
  const res = await call(`/public/orders/${id}`, {
    token,
    headers: { 'x-store-id': shop.storeId },
  });
  expect(res.status, res.text).toBe(200);
  return res.json.data.order;
}

describe('the delivery price before the checkout', () => {
  beforeAll(async () => {
    shop = await bootstrapMerchant('dsum-a');
    // Customer accounts live in the store's DO once its marker is on (read once and remembered, so before the first order).
    await e.PLATFORM_DB.prepare(
      'INSERT OR REPLACE INTO system_settings (id, key, value) VALUES (?1, ?2, \'{"on":true}\')'
    )
      .bind(`dsum-auth-${shop.storeId}`, `customer_auth_cutover.${shop.storeId}`)
      .run();
    await e.PLATFORM_DB.prepare(
      "INSERT OR REPLACE INTO store_features (id, store_id, feature_key, enabled, enabled_at) VALUES ('dsum-invoicing', ?1, 'accounting.invoicing', 1, ?2)"
    )
      .bind(shop.storeId, Date.now())
      .run();
    unset = await bootstrapMerchant('dsum-b', { live: false });
    const product = await call(`/stores/${shop.storeId}/products`, {
      method: 'POST',
      token: shop.token,
      body: { name: 'Linen scarf', price: PRICE, status: 'active', inventory: 50 },
    });
    productId = product.json?.data?.product?.id ?? product.json?.data?.id;
    expect(productId, product.text).toBeTruthy();
    // The fixture may open the shop with a free zone: a real answer of the owner, so "free" would be right. These cases are about
    // area prices alone.
    await setPrices(() => ({ fee: 5500 }));
    const { zones } = (await call(`/stores/${shop.storeId}/shipping`, { token: shop.token })).json
      .data as { zones: Array<{ id: string }> };
    for (const z of zones) {
      const gone = await call(`/stores/${shop.storeId}/shipping/${z.id}`, {
        method: 'DELETE',
        token: shop.token,
      });
      expect(gone.status, gone.text).toBeLessThan(300);
    }
  }, 120_000);

  it('a shop without any price is "unset", never free', async () => {
    expect(await summary(unset.storeId)).toMatchObject({ state: 'unset', freeOver: null });
  });

  it('one price for all of Egypt: the product page, the cart, the checkout and the order say the same', async () => {
    await setPrices(() => ({ fee: 5500 }));
    const page = await summary(shop.storeId); // product page: no cart, no address
    const cart = await summary(shop.storeId, { orderTotal: String(PRICE) });
    for (const s of [page, cart])
      expect(s).toMatchObject({ state: 'one', everywhere: true, minFee: 5500, maxFee: 5500 });
    expect((await quote('Aswan', 'Edfu', PRICE)).shippingCost).toBe(5500);
    expect(await orderFee('Aswan', 'Edfu', 1)).toBe(5500);
  });

  it('different prices: a range, and the shopper’s own place is what the checkout and the order charge', async () => {
    await setPrices(g => (g === 'Cairo' ? { fee: 5000, freeOver: 60_000 } : { fee: 9000 }));
    expect(await summary(shop.storeId)).toMatchObject({
      state: 'range',
      minFee: 5000,
      maxFee: 9000,
      everywhere: true,
      freeOver: null,
    });
    const own = await summary(shop.storeId, {
      governorate: 'Cairo',
      area: 'Maadi',
      orderTotal: String(PRICE),
    });
    expect(own).toMatchObject({
      state: 'one',
      minFee: 5000,
      freeOver: { amount: 60_000, missing: 30_000 },
    });
    expect((await quote('Cairo', 'Maadi', PRICE)).shippingCost).toBe(own.minFee);
    expect(await orderFee('Cairo', 'Maadi', 1)).toBe(own.minFee);
  });

  it('the thank-you page: the lines of a real order add up to its total, and the made-to-order days are on it', async () => {
    const cod = await call(`/payment-settings/store/${shop.storeId}/cod`, {
      method: 'PUT',
      token: shop.token,
      body: { isEnabled: true, fixedFee: 1500 },
    });
    expect(cod.status, cod.text).toBe(200);
    const coupon = await call(`/stores/${shop.storeId}/coupons`, {
      method: 'POST',
      token: shop.token,
      body: { code: 'TENOFF', name: 'Ten off', type: 'percentage', value: 10 },
    });
    expect(coupon.status, coupon.text).toBeLessThan(300);
    const lead = await call(`/stores/${shop.storeId}/products/${productId}`, {
      method: 'PUT',
      token: shop.token,
      body: { leadTimeDays: 4 },
    });
    expect(lead.status, lead.text).toBe(200);

    const order = await receiptOrder(
      await placeOrder('Cairo', 'Maadi', 1, { couponCode: 'TENOFF' })
    );
    const lines = orderSumLines(order);
    expect(lines).toEqual([
      { line: 'subtotal', amount: PRICE },
      { line: 'discount', amount: -3000 },
      { line: 'shipping', amount: 5000 },
      { line: 'codFee', amount: 1500 },
    ]);
    expect(lines.reduce((sum, l) => sum + l.amount, 0)).toBe(order.total);
    expect(order.items[0].product.leadTimeDays).toBe(4);
  });

  it('points are promised to shoppers only while the merchant’s own switch is on', async () => {
    const features = async () => {
      const res = await call(`/public/stores/${shop.slug}`);
      expect(res.status, res.text).toBe(200);
      return res.json.data.enabledFeatures as string[];
    };
    const flip = async (loyaltyEnabled: boolean) => {
      const res = await call(`/stores/${shop.storeId}/loyalty/settings`, {
        method: 'PUT',
        token: shop.token,
        body: { loyaltyEnabled },
      });
      expect(res.status, res.text).toBe(200);
    };
    const OFF = 'loyalty.switched_off'; // the account pages then look for points that are left
    const loyalty = async () => (await features()).filter(k => k === 'loyalty' || k === OFF);
    expect(await loyalty()).toEqual([OFF]);
    await flip(true);
    expect(await loyalty()).toEqual(['loyalty']);
    await flip(false);
    expect(await loyalty()).toEqual([OFF]);
  });

  it('from the free-over amount on, the summary, the checkout and the order are all free', async () => {
    const own = await summary(shop.storeId, {
      governorate: 'Cairo',
      area: 'Maadi',
      orderTotal: String(2 * PRICE),
    });
    expect(own).toMatchObject({ state: 'free', maxFee: 0, freeOver: null });
    expect(await quote('Cairo', 'Maadi', 2 * PRICE)).toMatchObject({
      shippingCost: 0,
      freeShipping: true,
    });
    expect(await orderFee('Cairo', 'Maadi', 2)).toBe(0);
  });

  it('a closed area is not delivered, and the prices of closed areas are not in the range', async () => {
    await setPrices((g, a) => (g === 'Cairo' && a !== 'Maadi' ? { fee: 4000 } : null));
    expect(await summary(shop.storeId)).toMatchObject({
      state: 'one',
      minFee: 4000,
      maxFee: 4000,
      everywhere: false,
    });
    const closed = { governorate: 'Cairo', area: 'Maadi' };
    expect((await summary(shop.storeId, closed)).state).toBe('unavailable');
    expect((await quote('Cairo', 'Maadi', PRICE)).matched).toBe(false);
    // a whole governorate without delivery: not the price of Cairo
    expect((await summary(shop.storeId, { governorate: 'Aswan', area: 'Edfu' })).state).toBe(
      'unavailable'
    );
    expect((await quote('Aswan', 'Edfu', PRICE)).matched).toBe(false);
  });

  it('a shop that switched every price off has no price: unset, not free', async () => {
    await setPrices(() => null);
    expect((await summary(shop.storeId)).state).toBe('unset');
  });

  it('an order placed while the shop has no price is never "free" on its receipt, also after the owner adds a price', async () => {
    const id = await placeOrder('Cairo', 'Maadi', 1);
    expect(await receiptOrder(id)).toMatchObject({ shipping: 0, deliveryUnset: true });

    const zone = await call(`/stores/${shop.storeId}/shipping`, {
      method: 'POST',
      token: shop.token,
      body: { name: 'Egypt', areas: ['Egypt', 'Maadi', 'Nasr City'], deliveryFee: 0 },
    });
    expect(zone.status, zone.text).toBeLessThan(300);
    expect(await receiptOrder(id)).toMatchObject({ shipping: 0, deliveryUnset: true });
    // the owner's own price of 0 is free
    const free = await receiptOrder(await placeOrder('Cairo', 'Nasr City', 1));
    expect(free).toMatchObject({ shipping: 0, deliveryUnset: false });

    const zoneId = zone.json.data.zone?.id ?? zone.json.data.id;
    const gone = await call(`/stores/${shop.storeId}/shipping/${zoneId}`, {
      method: 'DELETE',
      token: shop.token,
    });
    expect(gone.status, gone.text).toBeLessThan(300);
  });

  // No price but the zone of each case: every area price was switched off above.
  describe('receipt and invoice say what the order recorded, whatever the owner does with the prices later', () => {
    const zones = (path: string, method: string, body?: unknown) =>
      call(`/stores/${shop.storeId}/shipping${path}`, { method, token: shop.token, body });
    const addZone = async (body: object): Promise<string> => {
      const res = await zones('', 'POST', {
        name: 'Egypt',
        areas: ['Egypt', 'Maadi', 'Nasr City'],
        ...body,
      });
      expect(res.status, res.text).toBeLessThan(300);
      return res.json.data.zone?.id ?? res.json.data.id;
    };
    const change = async (id: string, method: string, body?: unknown) => {
      const res = await zones(`/${id}`, method, body);
      expect(res.status, res.text).toBeLessThan(300);
    };
    /** The order on both papers, with its amounts. */
    const papers = async (id: string) => {
      const { shipping, total, deliveryUnset } = await receiptOrder(id);
      const invoice = await call(`/stores/${shop.storeId}/orders/${id}/invoice?locale=en`, {
        token: shop.token,
      });
      expect(invoice.status, invoice.text.slice(0, 300)).toBe(200);
      const row = /Shipping<\/span><span class="val">([^<]*)</.exec(invoice.text)?.[1];
      return { shipping, total, deliveryUnset, invoice: row };
    };
    const FREE = { shipping: 0, total: 2 * PRICE, deliveryUnset: false, invoice: 'Free' };
    const UNSET = {
      shipping: 0,
      total: PRICE,
      deliveryUnset: true,
      invoice: 'Set by the store',
    };
    const overThreshold = { deliveryFee: 5000, freeShippingThreshold: 2 * PRICE };
    const cashFee = async (fixedFee: number) => {
      const cod = await call(`/payment-settings/store/${shop.storeId}/cod`, {
        method: 'PUT',
        token: shop.token,
        body: { isEnabled: true, fixedFee },
      });
      expect(cod.status, cod.text).toBe(200);
    };
    beforeAll(async () => {
      await setPrices(() => null);
      await cashFee(0);
    });
    afterAll(() => cashFee(1500)); // the tests below count on it

    it('the price is deleted later: a free order stays free', async () => {
      const zone = await addZone(overThreshold);
      const id = await placeOrder('Cairo', 'Maadi', 2);
      expect(await papers(id)).toEqual(FREE);
      await change(zone, 'DELETE');
      expect(await papers(id)).toEqual(FREE);
    });

    it('the price is switched off later: a free order stays free', async () => {
      const zone = await addZone(overThreshold);
      const id = await placeOrder('Cairo', 'Maadi', 2);
      await change(zone, 'PUT', { isActive: false });
      expect(await papers(id)).toEqual(FREE);
      await change(zone, 'DELETE');
    });

    it('an old switched-off price is switched on later: an order without a price does not become free', async () => {
      const zone = await addZone({ deliveryFee: 5000 });
      await change(zone, 'PUT', { isActive: false });
      const id = await placeOrder('Cairo', 'Maadi', 1);
      expect(await papers(id)).toEqual(UNSET);
      await change(zone, 'PUT', { isActive: true });
      expect(await papers(id)).toEqual(UNSET);
      await change(zone, 'DELETE');
    });

    it('an order from before the record keeps the old wording, also in a shop without a price', async () => {
      const id = await placeOrder('Cairo', 'Maadi', 1);
      expect(await papers(id)).toEqual(UNSET);
      // No write path can clear the record: a copy of the order comes in without that column, as an older shop's data did.
      const admin = async (action: string, body: string) => {
        const res = await e.STORE_DO.get(e.STORE_DO.idFromName(shop.storeId)).fetch(
          `https://api.ebda.app/cutover/stores/${shop.storeId}/${action}`,
          { method: 'POST', body }
        );
        const text = await res.text();
        expect(res.status, text.slice(0, 300)).toBe(200);
        return JSON.parse(text);
      };
      const dump = (await admin('__export', JSON.stringify({ table: 'orders' }))) as {
        columns: string[];
        pk: string[];
        rows: unknown[][];
      };
      const row = dump.rows.find(r => r[dump.columns.indexOf('id')] === id) ?? [];
      const { delivery_unset: recorded, ...order } = Object.fromEntries(
        dump.columns.map((c, i) => [c, row[i]])
      );
      expect(recorded).toBe(1);
      const old = {
        ...order,
        id: crypto.randomUUID(),
        order_number: 'OLD-1',
        idempotency_key: null,
        checkout_idempotency_key: null,
      };
      const head = {
        batch: 'dsum-old-order',
        table: 'orders',
        page: 0,
        columns: Object.keys(old),
        pk: dump.pk,
      };
      await admin('__import', `${JSON.stringify(head)}\n${JSON.stringify(Object.values(old))}\n`);
      expect(await papers(old.id)).toEqual({ ...UNSET, deliveryUnset: null, invoice: 'Free' });
    });

    it('a free-delivery coupon in a shop without a price is free', async () => {
      const coupon = await call(`/stores/${shop.storeId}/coupons`, {
        method: 'POST',
        token: shop.token,
        body: { code: 'SHIPFREE', name: 'Free delivery', type: 'free_shipping', value: 0 },
      });
      expect(coupon.status, coupon.text).toBeLessThan(300);
      const id = await placeOrder('Cairo', 'Maadi', 1, { couponCode: 'SHIPFREE' });
      expect(await papers(id)).toEqual({ ...FREE, total: PRICE });
    });
  });

  it('with area prices the checkout offers only those areas: a zone adds no price to the range', async () => {
    const admin = (path: string, method: string, body: unknown) =>
      call(`/stores/${unset.storeId}/shipping${path}`, { method, token: unset.token, body });
    const zone = await admin('', 'POST', { name: 'Cairo', areas: ['Cairo'], deliveryFee: 3000 });
    expect(zone.status, zone.text).toBeLessThan(300);
    const rates = await admin('/area-rates/bulk', 'PUT', {
      rates: [
        {
          country: 'Egypt',
          countryAr: 'مصر',
          governorate: 'Cairo',
          governorateAr: 'القاهرة',
          area: 'Maadi',
          areaAr: 'المعادي',
          deliveryFee: 5000,
          freeShippingThreshold: null,
          isActive: true,
        },
      ],
    });
    expect(rates.status, rates.text).toBe(200);
    const one = { minFee: 5000, maxFee: 5000 };
    const all = await summary(unset.storeId, { detail: '1' });
    expect(all).toMatchObject({ state: 'one', everywhere: false, ...one });
    expect(all.governorates).toEqual([
      expect.objectContaining({ en: 'Cairo', allAreas: false, ...one }),
    ]);
    expect(await summary(unset.storeId, { governorate: 'Cairo' })).toMatchObject({
      state: 'one',
      everywhere: false,
      ...one,
    });
  });

  it('lists the governorates with their prices for the shipping page', async () => {
    await setPrices(g =>
      g === 'Cairo'
        ? { fee: 5000 }
        : g === 'Giza'
          ? { fee: 0 }
          : g === 'Aswan'
            ? null
            : { fee: 9000 }
    );
    const { governorates } = await summary(shop.storeId, { detail: '1' });
    const of = (en: string) => governorates.find((g: { en: string }) => g.en === en);
    expect(of('Cairo')).toMatchObject({ minFee: 5000, maxFee: 5000, allAreas: true });
    expect(of('Giza')).toMatchObject({ minFee: 0, maxFee: 0 });
    expect(of('Aswan')).toBeUndefined();
  });

  it('the thank-you page with VAT and the wallet: VAT is one of the lines, the wallet is taken off the total, not off the lines', async () => {
    await setPrices(() => ({ fee: 5000 }));
    for (const key of ['customer_wallet', 'customer_wallet_checkout'])
      await e.PLATFORM_DB.prepare(
        'INSERT OR REPLACE INTO store_features (id, store_id, feature_key, enabled, enabled_at) VALUES (?1, ?2, ?3, 1, ?4)'
      )
        .bind(`dsum-${key}`, shop.storeId, key, Date.now())
        .run();
    // VAT can be switched on only after the platform verified the registration (TAX-2).
    const verified = await e.STORE_DO.get(e.STORE_DO.idFromName(shop.storeId)).mutate(
      shop.storeId,
      {
        actorRole: 'super_admin',
        ops: [
          {
            model: 'StoreTaxProfile',
            op: 'create',
            args: {
              data: {
                id: crypto.randomUUID(),
                storeId: shop.storeId,
                status: 'verified',
                taxRegistrationNumber: '123456789',
                legalName: 'Summary Shop LLC',
                verifiedAt: new Date().toISOString(),
              },
            },
          },
        ],
      }
    );
    expect(verified.ok, JSON.stringify(verified)).toBe(true);
    const rate = await call(`/stores/${shop.storeId}/tax/rates`, {
      method: 'POST',
      token: shop.token,
      body: { name: 'VAT', rate: 14, isActive: true },
    });
    expect(rate.status, rate.text).toBe(201);
    const vat = await call(`/stores/${shop.storeId}/tax/settings`, {
      method: 'PUT',
      token: shop.token,
      body: { taxEnabled: true, taxIncludedInPrice: false },
    });
    expect(vat.status, vat.text).toBe(200);

    const customerId = crypto.randomUUID();
    const registered = await doAuthOp(shop.storeId, 'register', {
      id: customerId,
      email: 'dsum-buyer@exit-test.invalid',
      passwordHash: 'x'.repeat(60),
      firstName: 'Nour',
      lastName: 'Buyer',
      verification: {
        tokenHash: 'a'.repeat(64),
        expiresAt: Date.now() + 3_600_000,
        rowId: 'v-dsum',
      },
    });
    expect(registered).toMatchObject({ ok: true });
    await authState(`user:tv:${customerId}`, [['set', `user:tv:${customerId}`, '0', {}]]);
    const token = await accessToken({
      userId: customerId,
      jti: `j-${customerId}`,
      role: 'customer',
      storeId: shop.storeId,
    });
    const credit = await call(
      `/stores/${shop.storeId}/customers/${customerId}/wallet/adjustments`,
      {
        method: 'POST',
        token: shop.token,
        body: { amount: 2000, note: 'goodwill', idempotencyKey: crypto.randomUUID() },
      }
    );
    expect(credit.status, credit.text).toBe(201);

    const id = await placeOrder(
      'Cairo',
      'Maadi',
      1,
      { couponCode: 'TENOFF', useWallet: true },
      token
    );
    const order = await receiptOrder(id, token);
    const lines = orderSumLines(order);
    expect(lines).toEqual([
      { line: 'subtotal', amount: PRICE },
      { line: 'discount', amount: -3000 },
      { line: 'shipping', amount: 5000 },
      { line: 'codFee', amount: 1500 },
      { line: 'tax', amount: 4690 }, // 14% of 335.00: goods after the discount + delivery + cash fee
    ]);
    expect(lines.reduce((sum, l) => sum + l.amount, 0)).toBe(order.total);
    // The receipt prints "From wallet" and "Amount due" (total - wallet) below the total.
    expect(order).toMatchObject({ total: 38_190, walletAmount: 2000 });
  });

  // After the test above: VAT of 14% is on.
  describe('the cart with VAT: "total before delivery" + the delivery row = what the order charges', () => {
    const PLACE = { governorate: 'Cairo', area: 'Maadi' };
    /** The two figures of the cart page, made as CartClient makes them, and the order that follows. */
    const cartAndOrder = async (goods: number, quantity = 1, couponCode?: string, discount = 0) => {
      const s = await summary(shop.storeId, {
        ...PLACE,
        orderTotal: String(goods),
        discount: String(discount),
      });
      const { total: beforeDelivery } = computeOrderAmounts({
        subtotal: goods,
        discount,
        shipping: 0,
        ...s.vat,
      });
      const id = await placeOrder(
        PLACE.governorate,
        PLACE.area,
        quantity,
        couponCode ? { couponCode } : {}
      );
      const order = await receiptOrder(id);
      expect(order).toMatchObject({ subtotal: goods, discount, codFee: 0 });
      return {
        beforeDelivery,
        delivery: s.withVat?.max ?? s.maxFee,
        summary: s,
        order: order.total,
      };
    };
    const vatInPrices = async (taxIncludedInPrice: boolean) => {
      const res = await call(`/stores/${shop.storeId}/tax/settings`, {
        method: 'PUT',
        token: shop.token,
        body: { taxEnabled: true, taxIncludedInPrice },
      });
      expect(res.status, res.text).toBe(200);
    };
    beforeAll(async () => {
      const cod = await call(`/payment-settings/store/${shop.storeId}/cod`, {
        method: 'PUT',
        token: shop.token,
        body: { isEnabled: true, fixedFee: 0 },
      });
      expect(cod.status, cod.text).toBe(200);
      await setPrices(() => ({ fee: 5000, freeOver: 60_000 }));
    });

    it('goods 300 + delivery 50, VAT on top: 342 + 57 = 399, never 392', async () => {
      expect(await cartAndOrder(PRICE)).toMatchObject({
        beforeDelivery: 34_200,
        delivery: 5700,
        order: 39_900,
      });
    });

    it('with a coupon of 10%: 307.80 + 57 = 364.80', async () => {
      expect(await cartAndOrder(PRICE, 1, 'TENOFF', 3000)).toMatchObject({
        beforeDelivery: 30_780,
        delivery: 5700,
        order: 36_480,
      });
    });

    it('free delivery over an amount: nothing is added', async () => {
      const free = await cartAndOrder(2 * PRICE, 2);
      expect(free).toMatchObject({ beforeDelivery: 68_400, delivery: 0, order: 68_400 });
      expect(free.summary.state).toBe('free');
    });

    it('VAT is rounded once on the whole order: the row is not a piaster off', async () => {
      const price = (value: number) =>
        call(`/stores/${shop.storeId}/products/${productId}`, {
          method: 'PUT',
          token: shop.token,
          body: { price: value },
        });
      expect((await price(29_004)).status).toBe(200);
      await setPrices(() => ({ fee: 5004 }));
      // 4060.56 and 700.56 both round up alone (4761 + 701); the order rounds 4761.12 to 4761
      expect(await cartAndOrder(29_004)).toMatchObject({
        beforeDelivery: 33_065,
        delivery: 5704,
        order: 38_769,
      });
      expect((await price(PRICE)).status).toBe(200);
      await setPrices(() => ({ fee: 5000, freeOver: 60_000 }));
    });

    it('prices that include VAT, right after the owner switched: 300 + 50 = 350, the row is the plain price', async () => {
      await vatInPrices(true);
      const included = await cartAndOrder(PRICE);
      expect(included).toMatchObject({ beforeDelivery: PRICE, delivery: 5000, order: 35_000 });
      expect(included.summary.withVat).toBeUndefined();
      await vatInPrices(false);
    });
  });
});
