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
import { doDeleteMany, doRead, doSetStoreFields } from './do-read';
import { identityAccessToken } from './helpers';

const e = env as unknown as { E2E_DB: string };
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
/** Quote as cart and checkout ask for it, place the order, read it back as shopper and merchant. */
async function buy(m: Merchant, productId: string, gov: typeof CAIRO) {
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
  const placed = await call('/public/orders', {
    method: 'POST',
    headers,
    body: {
      paymentMethod: 'cod',
      shippingAddress: {
        firstName: 'Test',
        lastName: 'Buyer',
        address1: '1 Test St',
        city: gov.en,
        governorate: gov.en,
        area,
        phone: `+2010${String(6_000_000 + session).padStart(8, '0')}`,
        country: 'EG',
      },
      // a client that asserts its own fee is ignored
      shipping: 1,
    },
  });
  expect(placed.status, placed.text).toBeLessThan(300);
  const id: string = placed.json.data.order?.id ?? placed.json.data.id;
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
    quote: quote.json.data,
    stored: stored!,
    page: of(page.json),
    merchant: of(merchant.json),
  };
}

describe.skipIf(e.E2E_DB === '1')('delivery price before the shop opens', () => {
  let su = '';
  beforeAll(async () => {
    su = await identityAccessToken({ sub: 'super-delivery', stores: [], pa: 'super_admin' });
  });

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
      delivery(a, { mode: 'one_price', feeMinor: 5500 }),
      delivery(a, { mode: 'one_price', feeMinor: 5500 }),
    ]);
    expect(twice.map(r => r.status)).toEqual([200, 200]);
    expect(await rates(a)).toHaveLength(AREAS);
    // two stores: a's answer is not b's, and a's owner cannot answer for b
    expect(await rates(b)).toHaveLength(0);
    expect((await goLive(b)).json?.error?.code).toBe('DELIVERY_PRICE_REQUIRED');
    expect((await delivery(b, { mode: 'free' }, a.token)).status).toBe(403);
    expect((await delivery(b, { mode: 'free' })).status).toBe(200);
    expect((await goLive(a)).status).toBe(200);
    expect((await goLive(b)).status).toBe(200);

    const pa = await addProduct(a);
    const pb = await addProduct(b);
    const expectFee = (o: Awaited<ReturnType<typeof buy>>, fee: number) => {
      expect(o.quote).toMatchObject({
        matched: true,
        noRatesConfigured: false, // 0 on purpose is an answer, not "unknown"
        shippingCost: fee,
      });
      expect(o.stored.shipping).toBe(fee);
      expect(o.stored.total).toBe(PRICE + fee);
      expect([o.page.shipping, o.page.total]).toEqual([fee, PRICE + fee]);
      expect([o.merchant.shipping, o.merchant.total]).toEqual([fee, PRICE + fee]);
    };
    expectFee(await buy(a, pa, CAIRO), 5500);
    expectFee(await buy(b, pb, CAIRO), 0);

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
    expectFee(await buy(a, pa, ALEX), 8000);
    expectFee(await buy(a, pa, CAIRO), 5500);
    const choice = await call(`/onboarding/stores/${a.storeId}/delivery`, { token: a.token });
    expect(choice.json?.data).toEqual({ mode: 'custom' });
  });

  it('an open store without rates stays open, and comes back after a suspension', async () => {
    const m = await readyButDelivery('dlv-open');
    expect((await delivery(m, { mode: 'free' })).status).toBe(200);
    expect((await goLive(m)).status).toBe(200);
    // the owner deletes every rate of the open shop: it stays open, and the dashboard warning is what they get
    await doDeleteMany(m.storeId, 'ShippingAreaRate', { storeId: m.storeId });
    expect((await goLive(m)).status).toBe(200);
    const set = (status: string) =>
      call(`/stores/${m.storeId}/status`, { method: 'PATCH', token: su, body: { status } });
    expect((await set('suspended')).status).toBe(200);
    const back = await set('active');
    expect(back.status, back.text).toBe(200);
  });
});
