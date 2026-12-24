/// <reference types="@cloudflare/vitest-pool-workers/types" />
/**
 * DELIVERY-PRICE-BEFORE-OPEN-1 on the built Worker (workerd + D1 + StoreDO): a closed store opens only after its owner set a
 * delivery price or chose free delivery, on EVERY way to publish; and the fee the shopper sees, the order, the order page and
 * the merchant's order carry exactly that fee.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { EGYPT_GOVERNORATES } from '@ebda/shared';
import { bootstrapMerchant, call, type Merchant } from './merchant-fixture';
import { doCreate, doDeleteMany, doRead, doSetStoreFields } from './do-read';
import { identityAccessToken } from './helpers';

const e = env as unknown as {
  E2E_DB: string;
  API: { fetch(u: string, i?: RequestInit): Promise<Response> };
  PLATFORM_DB: { prepare(sql: string): { bind(...v: unknown[]): { run(): Promise<unknown> } } };
};
const AREAS = EGYPT_GOVERNORATES.reduce((n, g) => n + g.areas.length, 0);
const CAIRO = EGYPT_GOVERNORATES.find(g => g.en === 'Cairo')!;
const ALEX = EGYPT_GOVERNORATES.find(g => g.en === 'Alexandria')!;
const PRICE = 20000;

const delivery = (m: Merchant, body: unknown, token = m.token) =>
  call(`/onboarding/stores/${m.storeId}/delivery`, { method: 'PUT', token, body });
const goLive = (m: Merchant) =>
  call(`/onboarding/stores/${m.storeId}/go-live`, { method: 'POST', token: m.token });
const rates = (m: Merchant) =>
  doRead<{ governorate: string; area: string; deliveryFee: number; isActive: boolean }>(
    m.storeId,
    'ShippingAreaRate',
    { where: { storeId: m.storeId } }
  );
const statusOf = async (m: Merchant) =>
  (await call(`/stores/${m.storeId}`, { token: m.token })).json?.data?.store?.status ??
  (await call(`/stores/${m.storeId}`, { token: m.token })).json?.data?.status;

/** Everything go-live needs except the delivery answer. */
async function readyButDelivery(label: string): Promise<Merchant> {
  const m = await bootstrapMerchant(label, { live: false, look: false });
  await call(`/onboarding/stores/${m.storeId}/payment-methods`, {
    method: 'PUT',
    token: m.token,
    body: { cod: true },
  });
  const pay = await call(`/stores/${m.storeId}/billing/payment-method`, {
    method: 'POST',
    token: m.token,
    body: { method: 'instapay' },
  });
  expect(pay.status, pay.text).toBeLessThan(300);
  return m;
}

async function addProduct(m: Merchant): Promise<string> {
  const p = await call(`/stores/${m.storeId}/products`, {
    method: 'POST',
    token: m.token,
    body: { name: 'Cotton shirt', price: PRICE, inventory: 50, status: 'active' },
  });
  expect(p.status, p.text).toBeLessThan(300);
  return p.json.data.product?.id ?? p.json.data.id;
}

let session = 0;
/**
 * The real checkout: the delivery quote, the checkout total, the order with the total the shopper saw, the payment; then the
 * order as stored, as the thank-you page reads it and as the merchant reads it.
 */
async function buy(
  m: Merchant,
  productId: string,
  gov: typeof CAIRO,
  { method = 'cod', couponCode }: { method?: 'cod' | 'instapay'; couponCode?: string } = {}
) {
  const headers = { 'x-store-id': m.storeId, 'x-session-id': `sess-delivery-${++session}` };
  const area = gov.areas[0]!.en;
  const add = await call('/public/cart/items', {
    method: 'POST',
    headers,
    body: { productId, quantity: 1 },
  });
  expect(add.status, add.text).toBeLessThan(300);
  const quote = await call(`/stores/public/${m.storeId}/shipping/calculate`, {
    method: 'POST',
    body: { area, governorate: gov.en, orderTotal: PRICE },
  });
  const order = {
    paymentMethod: method,
    ...(couponCode ? { couponCode } : {}),
    shippingAddress: {
      firstName: 'Test',
      lastName: 'Buyer',
      address1: '1 Test St',
      city: gov.en || 'Test city',
      ...(gov.en ? { governorate: gov.en } : {}),
      area,
      phone: `+2010${String(6_000_000 + session).padStart(8, '0')}`,
      country: 'EG',
    },
  };
  const checkout = await call('/public/orders/quote', { method: 'POST', headers, body: order });
  expect(checkout.status, checkout.text).toBe(200);
  const placed = await call('/public/orders', {
    method: 'POST',
    headers,
    body: {
      ...order,
      expectedTotal: checkout.json.data.quote.total,
      // a client that asserts its own fee is ignored
      shipping: 1,
    },
  });
  expect(placed.status, placed.text).toBeLessThan(300);
  const id: string = placed.json.data.order?.id ?? placed.json.data.id;
  const pay = await call('/payments/create', {
    method: 'POST',
    headers,
    body: { orderId: id, provider: method },
  });
  expect(pay.status, pay.text).toBe(200);
  const viewToken: string = placed.json.data.viewToken ?? placed.json.data.order?.viewToken ?? '';
  const [stored] = await doRead<{ subtotal: number; shipping: number; tax: number; total: number }>(
    m.storeId,
    'Order',
    { where: { id } }
  );
  const page = await call(`/public/orders/${id}?token=${encodeURIComponent(viewToken)}`, {
    headers: { ...headers, 'x-order-token': viewToken },
  });
  expect(page.status, page.text).toBe(200);
  const merchant = await call(`/stores/${m.storeId}/orders/${id}`, { token: m.token });
  expect(merchant.status, merchant.text).toBe(200);
  const of = (j: any) => j.data.order ?? j.data;
  return {
    id,
    quote: quote.json.data,
    checkout: checkout.json.data.quote as { shipping: number; total: number },
    stored: stored!,
    page: of(page.json),
    merchant: of(merchant.json),
  };
}

/** Books on a paid plan, then open. Both answers are cached, so the status write after them drops the cached ones. */
async function openWithBooks(m: Merchant, su: string): Promise<void> {
  await e.PLATFORM_DB.prepare(
    "UPDATE store_subscriptions SET plan_code = 'pro', status = 'active' WHERE store_id = ?1"
  )
    .bind(m.storeId)
    .run();
  await e.PLATFORM_DB.prepare(
    "INSERT OR REPLACE INTO store_features (id, store_id, feature_key, enabled, enabled_at) VALUES (?1, ?2, 'accounting.basic', 1, ?3)"
  )
    .bind(`books-${m.storeId}`, m.storeId, Date.now())
    .run();
  const r = await call(`/stores/${m.storeId}/status`, {
    method: 'PATCH',
    token: su,
    body: { status: 'active' },
  });
  expect(r.status, r.text).toBe(200);
}

/** The money arrived (cash at the door, or the merchant confirms the transfer): the receipt and the sale in the books. */
async function settle(m: Merchant, orderId: string, method: 'cod' | 'instapay') {
  const step = async (path: string, verb: string, body: unknown) => {
    const r = await call(`/stores/${m.storeId}/orders/${orderId}${path}`, {
      method: verb,
      token: m.token,
      body,
    });
    expect(r.status, `${path}: ${r.text}`).toBeLessThan(300);
  };
  if (method === 'instapay') await step('/confirm-instapay', 'POST', {});
  else
    for (const status of ['confirmed', 'shipped', 'delivered'])
      await step('/status', 'PUT', { status });
  let entry: { id: string } | undefined;
  for (let i = 0; i < 100 && !entry; i++) {
    [entry] = await doRead<{ id: string }>(m.storeId, 'JournalEntry', {
      where: { storeId: m.storeId, source: 'order', sourceId: orderId },
    });
    if (!entry) await new Promise(r => setTimeout(r, 100));
  }
  expect(entry, 'the sale is in the books').toBeDefined();
  const accounts = await doRead<{ id: string; code: string }>(m.storeId, 'Account', {
    where: { storeId: m.storeId },
  });
  const lines = await doRead<{ accountId: string; debit: number; credit: number }>(
    m.storeId,
    'JournalLine',
    { where: { entryId: entry!.id } }
  );
  const sum = (code: string, side: 'debit' | 'credit') =>
    lines
      .filter(l => accounts.find(a => a.id === l.accountId)?.code === code)
      .reduce((s, l) => s + l[side], 0);
  const docs = await doRead<{
    totalAmount: number;
    payload: { totals: { shipping: number; total: number } };
  }>(m.storeId, 'FiscalDocument', { where: { storeId: m.storeId, orderId } });
  expect(docs).toHaveLength(1);
  return {
    receipt: docs[0]!,
    deliveryIncome: sum('4010', 'credit'),
    moneyIn: sum(method === 'cod' ? '1020' : '1000', 'debit'),
  };
}

describe.skipIf(e.E2E_DB === '1')('delivery price before the shop opens', () => {
  let su = '';
  beforeAll(async () => {
    su = await identityAccessToken({ sub: 'super-delivery', stores: [], pa: 'super_admin' });
  });

  /** A store that is open and has no delivery price, as the ones opened before the rule. The super admin acts for it. */
  async function openBeforeTheRule(label: string): Promise<Merchant> {
    const owner = await readyButDelivery(label);
    const made = await e.API.fetch('https://api.ebda.app/__dev/create-store', {
      method: 'POST',
      body: JSON.stringify({
        ownerId: owner.sub,
        name: 'Old Shop',
        slug: `${label}-open`,
        operator: true,
      }),
    });
    const storeId = ((await made.json()) as { id: string }).id;
    const cod = await call(`/onboarding/stores/${storeId}/payment-methods`, {
      method: 'PUT',
      token: su,
      body: { cod: true },
    });
    expect(cod.status, cod.text).toBe(200);
    return { ...owner, storeId, token: su };
  }
  const zones = (m: Merchant) =>
    doRead<{ id: string; name: string; deliveryFee: number }>(m.storeId, 'ShippingZone', {
      where: { storeId: m.storeId },
    });
  /** The dashboard warning "No delivery rates set". */
  const warned = async (m: Merchant) => {
    const r = await call(`/stores/${m.storeId}/attention`, { token: m.token });
    expect(r.status, r.text).toBe(200);
    return r.text.includes('no_delivery_rates');
  };

  it('every way to publish a closed store is refused without a delivery answer and works with one', async () => {
    const m = await readyButDelivery('dlv-gate');
    const ways: Array<[string, () => ReturnType<typeof call>]> = [
      ['setup, billing page and assistant (go-live)', () => goLive(m)],
      [
        'PATCH /stores/:id/status',
        () =>
          call(`/stores/${m.storeId}/status`, {
            method: 'PATCH',
            token: su,
            body: { status: 'active' },
          }),
      ],
      [
        'PATCH /admin/stores/:id/status',
        () =>
          call(`/admin/stores/${m.storeId}/status`, {
            method: 'PATCH',
            token: su,
            body: { status: 'active' },
          }),
      ],
      [
        'PUT /admin/stores/:id',
        () =>
          call(`/admin/stores/${m.storeId}`, {
            method: 'PUT',
            token: su,
            body: { status: 'active' },
          }),
      ],
    ];
    for (const [name, publish] of ways) {
      const r = await publish();
      expect(r.status, `${name}: ${r.text}`).toBe(400);
      expect(r.json?.error?.code, name).toBe('DELIVERY_PRICE_REQUIRED');
      expect(await statusOf(m), name).toBe('inactive');
    }
    expect((await delivery(m, { mode: 'free' })).status).toBe(200);
    for (const [name, publish] of ways) {
      await doSetStoreFields(m.storeId, { status: 'inactive' });
      const r = await publish();
      expect(r.status, `${name}: ${r.text}`).toBe(200);
    }
  });

  it('a price set in settings (a zone) is an answer too, and setup does not write over it', async () => {
    const m = await readyButDelivery('dlv-zone');
    const z = await call(`/stores/${m.storeId}/shipping`, {
      method: 'POST',
      token: m.token,
      body: { name: 'Cairo', areas: ['Cairo'], deliveryFee: 4500 },
    });
    expect(z.status, z.text).toBe(201);
    const again = await delivery(m, { mode: 'one_price', feeMinor: 9900 });
    expect([again.status, again.json?.error?.code]).toEqual([409, 'DELIVERY_SET_IN_SETTINGS']);
    expect(await rates(m)).toHaveLength(0);
    expect((await goLive(m)).status).toBe(200);
  });

  it('only whole piasters above 0 are a price; nothing is written for anything else', async () => {
    const m = await readyButDelivery('dlv-input');
    for (const feeMinor of [0, -100, 49.5, '5000', null, 1_000_001]) {
      const r = await delivery(m, { mode: 'one_price', feeMinor });
      expect(r.status, `${String(feeMinor)}: ${r.text}`).toBe(400);
    }
    expect((await delivery(m, {})).status).toBe(400);
    expect(await rates(m)).toHaveLength(0);
  });

  it('one price, a governorate price and free delivery reach quote, order, order page and merchant; stores never mix', async () => {
    const a = await readyButDelivery('dlv-a');
    const b = await readyButDelivery('dlv-b');
    // a double submit leaves one row per area
    const twice = await Promise.all([
      delivery(a, { mode: 'one_price', feeMinor: 5550 }),
      delivery(a, { mode: 'one_price', feeMinor: 5550 }),
    ]);
    expect(twice.map(r => r.status)).toEqual([200, 200]);
    expect(await rates(a)).toHaveLength(AREAS);
    // two stores: a's answer is not b's, and a's owner cannot answer for b
    expect(await rates(b)).toHaveLength(0);
    expect((await goLive(b)).json?.error?.code).toBe('DELIVERY_PRICE_REQUIRED');
    expect((await delivery(b, { mode: 'free' }, a.token)).status).toBe(403);
    expect((await delivery(b, { mode: 'free' })).status).toBe(200);
    for (const m of [a, b]) {
      const instapay = await call(`/onboarding/stores/${m.storeId}/payment-methods`, {
        method: 'PUT',
        token: m.token,
        body: { cod: true, instapay: { enabled: true, handle: 'shop@instapay' } },
      });
      expect(instapay.status, instapay.text).toBe(200);
      expect((await goLive(m)).status).toBe(200);
      await openWithBooks(m, su);
    }

    const pa = await addProduct(a);
    const pb = await addProduct(b);
    /** `fee` is what the shopper pays for delivery; `area` what the area costs (they differ with a free delivery coupon). */
    const expectFee = async (
      m: Merchant,
      o: Awaited<ReturnType<typeof buy>>,
      fee: number,
      { method = 'cod', area = fee }: { method?: 'cod' | 'instapay'; area?: number } = {}
    ) => {
      const total = PRICE + fee;
      expect(o.quote).toMatchObject({
        matched: true,
        noRatesConfigured: false, // 0 on purpose is an answer, not "unknown"
        shippingCost: area,
      });
      for (const seen of [o.checkout, o.stored, o.page, o.merchant])
        expect([seen.shipping, seen.total]).toEqual([fee, total]);
      const s = await settle(m, o.id, method);
      expect([s.receipt.payload.totals.shipping, s.receipt.payload.totals.total]).toEqual([
        fee,
        total,
      ]);
      expect(s.receipt.totalAmount).toBe(total);
      expect([s.deliveryIncome, s.moneyIn]).toEqual([fee, total]);
    };
    await expectFee(a, await buy(a, pa, CAIRO), 5550);
    await expectFee(a, await buy(a, pa, CAIRO, { method: 'instapay' }), 5550, {
      method: 'instapay',
    });
    await expectFee(b, await buy(b, pb, CAIRO), 0);
    await expectFee(b, await buy(b, pb, CAIRO, { method: 'instapay' }), 0, { method: 'instapay' });
    const coupon = await call(`/stores/${a.storeId}/coupons`, {
      method: 'POST',
      token: a.token,
      body: { code: 'FREEDLV', name: 'Free delivery', type: 'free_shipping', value: 0 },
    });
    expect(coupon.status, coupon.text).toBeLessThan(300);
    await expectFee(a, await buy(a, pa, CAIRO, { couponCode: 'FREEDLV' }), 0, { area: 5550 });

    // the owner prices Alexandria in settings: only Alexandria changes, the rest of Egypt keeps the setup price
    const alex = await call(`/stores/${a.storeId}/shipping/area-rates/bulk`, {
      method: 'PUT',
      token: a.token,
      body: {
        rates: ALEX.areas.map(x => ({
          governorate: ALEX.en,
          governorateAr: ALEX.ar,
          area: x.en,
          areaAr: x.ar,
          deliveryFee: 8000,
        })),
      },
    });
    expect(alex.status, alex.text).toBe(200);
    await expectFee(a, await buy(a, pa, ALEX), 8000);
    await expectFee(a, await buy(a, pa, CAIRO), 5550);
    const state = await call('/onboarding/state', { token: a.token });
    expect(state.json?.data?.delivery).toEqual({ mode: 'custom' });
  }, 240_000);

  it('setup reads back what was answered, and a switched-off price is no answer', async () => {
    const m = await readyButDelivery('dlv-state');
    const answered = async () =>
      (await call('/onboarding/state', { token: m.token })).json?.data?.delivery;
    expect(await answered()).toEqual({ mode: 'none' });
    await delivery(m, { mode: 'one_price', feeMinor: 6050 });
    expect(await answered()).toEqual({ mode: 'one_price', feeMinor: 6050 });
    const off = await call(`/stores/${m.storeId}/shipping/area-rates/bulk`, {
      method: 'PUT',
      token: m.token,
      body: {
        rates: EGYPT_GOVERNORATES.flatMap(g =>
          g.areas.map(x => ({
            governorate: g.en,
            governorateAr: g.ar,
            area: x.en,
            areaAr: x.ar,
            deliveryFee: 6050,
            isActive: false,
          }))
        ),
      },
    });
    expect(off.status, off.text).toBe(200);
    expect(await answered()).toEqual({ mode: 'none' });
    expect((await goLive(m)).json?.error?.code).toBe('DELIVERY_PRICE_REQUIRED');
    expect((await delivery(m, { mode: 'free' })).json?.data).toEqual({ mode: 'free' });
  });

  it('setup does not write over a price that was changed in settings after the page was opened', async () => {
    const m = await readyButDelivery('dlv-stale');
    const fees = async () => [...new Set((await rates(m)).map(r => r.deliveryFee))];
    // the "one price" card in settings
    const settings = async (deliveryFee: number) => {
      const r = await call(`/stores/${m.storeId}/shipping/area-rates/bulk`, {
        method: 'PUT',
        token: m.token,
        body: {
          rates: EGYPT_GOVERNORATES.flatMap(g =>
            g.areas.map(x => ({
              governorate: g.en,
              governorateAr: g.ar,
              area: x.en,
              areaAr: x.ar,
              deliveryFee,
            }))
          ),
        },
      });
      expect(r.status, r.text).toBe(200);
    };
    const price = (feeMinor: number) => ({ mode: 'one_price', feeMinor });
    expect((await delivery(m, price(6000))).status).toBe(200);
    await settings(7000);
    // opened before any price, and opened at 60: both are told 70, and 70 stays
    for (const loaded of [undefined, { mode: 'none' }, price(6000), { mode: 'free' }]) {
      const r = await delivery(m, { ...price(6500), loaded });
      expect([r.status, r.json?.error?.code], r.text).toEqual([409, 'DELIVERY_PRICE_CHANGED']);
      expect(r.json.error.details).toMatchObject({
        current: price(7000),
        messageAr: 'سعر التوصيل اتغيّر بعد ما فتحت الصفحة، فاللي كتبته متحفظش.',
      });
      expect(await fees()).toEqual([7000]);
    }
    // the page that shows 70 may change it, twice the same answer is fine, and free is a change like any other
    expect((await delivery(m, { ...price(6500), loaded: price(7000) })).status).toBe(200);
    expect((await delivery(m, { ...price(6500), loaded: price(7000) })).status).toBe(200);
    expect(await fees()).toEqual([6500]);
    expect((await delivery(m, { mode: 'free', loaded: price(6500) })).status).toBe(200);
    expect(await fees()).toEqual([0]);
    expect(await rates(m)).toHaveLength(AREAS);
    // two different first answers at once: one price, and the other page is told
    const two = await readyButDelivery('dlv-race');
    const both = await Promise.all([delivery(two, price(5000)), delivery(two, price(9000))]);
    expect(both.map(r => r.status).sort()).toEqual([200, 409]);
    const won = both.find(r => r.status === 200)!.json.data;
    expect(new Set((await rates(two)).map(r => r.deliveryFee))).toEqual(new Set([won.feeMinor]));
  }, 60_000);

  it('the website checkout: the same amounts for listed areas, and a typed name gets the price of its place', async () => {
    const a = await readyButDelivery('dlv-typed-a');
    const b = await readyButDelivery('dlv-typed-b');
    for (const [m, fee] of [
      [a, 5000],
      [b, 3000],
    ] as const) {
      expect((await delivery(m, { mode: 'one_price', feeMinor: fee })).status).toBe(200);
      expect((await goLive(m)).status).toBe(200);
    }
    const pa = await addProduct(a);
    const pb = await addProduct(b);
    const typed = (area: string) => ({ ...CAIRO, en: '', areas: [{ en: area, ar: area }] });
    const fee = async (m: Merchant, p: string, gov: typeof CAIRO) => {
      const o = await buy(m, p, gov);
      expect([o.checkout.shipping, o.stored.shipping]).toEqual([
        o.quote.shippingCost,
        o.quote.shippingCost,
      ]);
      return o.stored.shipping;
    };
    expect(await fee(a, pa, typed('كفر غير معروف'))).toBe(5000);
    expect(await fee(b, pb, typed('مدينة نصر'))).toBe(3000);
    const alex = await call(`/stores/${a.storeId}/shipping/area-rates/bulk`, {
      method: 'PUT',
      token: a.token,
      body: {
        rates: ALEX.areas.map(x => ({
          governorate: ALEX.en,
          governorateAr: ALEX.ar,
          area: x.en,
          areaAr: x.ar,
          deliveryFee: 8000,
        })),
      },
    });
    expect(alex.status, alex.text).toBe(200);
    expect([await fee(a, pa, CAIRO), await fee(a, pa, ALEX)]).toEqual([5000, 8000]);
    for (const name of ['مدينة نصر', 'Nasr City', 'القاهرة', 'Cairo', 'مدينه نصر'])
      expect(await fee(a, pa, typed(name)), name).toBe(5000);
    expect(await fee(a, pa, typed('الاسكندريه'))).toBe(8000);
    // two prices and an unknown place: no price is made up
    const unknown = await call(`/stores/public/${a.storeId}/shipping/calculate`, {
      method: 'POST',
      body: { area: 'كفر غير معروف', orderTotal: PRICE },
    });
    expect(unknown.json?.data).toMatchObject({ matched: false, storeHasAreaRates: true });
  }, 120_000);

  it('a store suspended while closed comes back closed; its owner then sets the price and publishes', async () => {
    for (const [label, path, verb] of [
      ['dlv-susp-a', 'stores/:id/status', 'PATCH'],
      ['dlv-susp-b', 'admin/stores/:id/status', 'PATCH'],
      ['dlv-susp-c', 'admin/stores/:id', 'PUT'],
    ] as const) {
      const m = await readyButDelivery(label);
      const set = (status: string) =>
        call(`/${path.replace(':id', m.storeId)}`, {
          method: verb,
          token: su,
          body: status === 'suspended' ? { status, reason: `reason of ${label}` } : { status },
        });
      // every way asks for the reason, and the merchant reads it (SUSPEND-TWO-HOLDS-1222)
      const bare = await call(`/${path.replace(':id', m.storeId)}`, {
        method: verb,
        token: su,
        body: { status: 'suspended' },
      });
      expect([bare.status, bare.json?.error?.code], path).toEqual([
        400,
        'SUSPENSION_REASON_REQUIRED',
      ]);
      expect(await statusOf(m), path).toBe('inactive');
      const down = await set('suspended');
      expect(down.status, down.text).toBe(200);
      const read = await call(`/stores/${m.storeId}/suspension`, { token: m.token });
      expect(read.json?.data, path).toMatchObject({
        kind: 'policy',
        reason: `reason of ${label}`,
      });
      expect((await delivery(m, { mode: 'free' })).status, 'read-only while suspended').toBe(403);
      const lifted = await set('active');
      expect(lifted.status, lifted.text).toBe(200);
      expect(await statusOf(m), path).toBe('inactive');
      // closed as before: the super admin cannot publish it without a price either, the owner can set one and publish
      expect((await set('active')).json?.error?.code, path).toBe('DELIVERY_PRICE_REQUIRED');
      expect((await goLive(m)).json?.error?.code, path).toBe('DELIVERY_PRICE_REQUIRED');
      expect((await delivery(m, { mode: 'free' })).status).toBe(200);
      // suspended while closed once more, now with a price: still not published by lifting it
      expect((await set('suspended')).status).toBe(200);
      expect((await set('active')).status).toBe(200);
      expect(await statusOf(m), path).toBe('inactive');
      const live = await goLive(m);
      expect(live.status, live.text).toBe(200);
      // now it WAS open: the next suspension gives it back open, whatever its prices are
      await doDeleteMany(m.storeId, 'ShippingAreaRate', { storeId: m.storeId });
      expect((await set('suspended')).status).toBe(200);
      expect((await set('active')).status, path).toBe(200);
      expect(await statusOf(m), path).toBe('active');
    }
  }, 120_000);

  it('a store that was open before the rule and has no price sells exactly as before', async () => {
    const old = await openBeforeTheRule('dlv-old');
    const o = await buy(old, await addProduct(old), CAIRO);
    expect(o.quote).toMatchObject({ noRatesConfigured: true, shippingCost: 0 });
    for (const seen of [o.checkout, o.stored, o.page, o.merchant])
      expect([seen.shipping, seen.total]).toEqual([0, PRICE]);
    expect(await rates(old)).toHaveLength(0);
    expect(await warned(old)).toBe(true);
    expect(await statusOf(old)).toBe('active');
  }, 60_000);

  it('an open store with its own prices keeps them, can save them again, and setup never writes over them', async () => {
    const old = await openBeforeTheRule('dlv-priced');
    const zone = {
      name: 'Cairo',
      areas: ['Cairo'],
      deliveryFee: 4575,
      freeShippingThreshold: 90050,
    };
    const path = `/stores/${old.storeId}/shipping`;
    const made = await call(path, { method: 'POST', token: su, body: zone });
    expect(made.status, made.text).toBe(201);
    const productId = await addProduct(old);
    const before = await buy(old, productId, CAIRO);
    for (const seen of [before.checkout, before.stored, before.page, before.merchant])
      expect([seen.shipping, seen.total]).toEqual([4575, PRICE + 4575]);
    expect(await warned(old)).toBe(false);
    const setup = await delivery(old, { mode: 'free' });
    expect(setup.json?.error?.code, setup.text).toBe('DELIVERY_SET_IN_SETTINGS');
    const [stored] = await zones(old);
    const again = await call(`${path}/${stored!.id}`, { method: 'PUT', token: su, body: zone });
    expect(again.status, again.text).toBe(200);
    expect((await buy(old, productId, CAIRO)).stored.shipping).toBe(4575);
    expect(await statusOf(old)).toBe('active');
  }, 60_000);

  it('a fraction of a piaster could never be stored, so refusing it at the API changes no existing price', async () => {
    const old = await openBeforeTheRule('dlv-fraction');
    const path = `/stores/${old.storeId}/shipping`;
    const zone = { name: 'Cairo', areas: ['Cairo'], deliveryFee: 4550 };
    for (const bad of [{ deliveryFee: 45.5 }, { freeShippingThreshold: 900.5 }]) {
      const r = await call(path, { method: 'POST', token: su, body: { ...zone, ...bad } });
      expect(r.status, r.text).toBe(400);
    }
    expect(await zones(old)).toHaveLength(0);
    // below the API: the store's own database takes no fraction either, so no existing shop can hold one
    for (const bad of [{ deliveryFee: 4550.5 }, { freeShippingThreshold: 900.5 }])
      await expect(
        doCreate(old.storeId, 'ShippingZone', {
          storeId: old.storeId,
          ...zone,
          areasAr: [],
          ...bad,
        })
      ).rejects.toThrow(/needs an integer/);
    expect(await zones(old)).toHaveLength(0);
  }, 60_000);

  it('an open store without rates stays open, and comes back after a suspension', async () => {
    const m = await readyButDelivery('dlv-open');
    expect((await delivery(m, { mode: 'free' })).status).toBe(200);
    expect((await goLive(m)).status).toBe(200);
    // the owner deletes every rate of the open shop: it stays open, and the dashboard warning is what they get
    await doDeleteMany(m.storeId, 'ShippingAreaRate', { storeId: m.storeId });
    expect((await goLive(m)).status).toBe(200);
    const set = (status: string) =>
      call(`/stores/${m.storeId}/status`, {
        method: 'PATCH',
        token: su,
        body: status === 'suspended' ? { status, reason: 'a test suspension' } : { status },
      });
    expect((await set('suspended')).status).toBe(200);
    const back = await set('active');
    expect(back.status, back.text).toBe(200);
  });
});
