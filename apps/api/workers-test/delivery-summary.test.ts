/// <reference types="@cloudflare/vitest-pool-workers/types" />
import { beforeAll, describe, expect, it } from 'vitest';
import { EGYPT_GOVERNORATES, orderSumLines } from '@ebda/shared';
import { bootstrapMerchant, call, type Merchant } from './merchant-fixture';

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
  extra: Record<string, unknown> = {}
): Promise<string> {
  const headers = {
    'x-store-id': shop.storeId,
    'x-session-id': `sess-delivery-summary-${++session}`,
  };
  const add = await call('/public/cart/items', {
    method: 'POST',
    headers,
    body: { productId, quantity },
  });
  expect(add.status, add.text).toBeLessThan(300);
  const res = await call('/public/orders', {
    method: 'POST',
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

/** The order as the thank-you page reads it: the shopper's own route, as a guest. */
async function receiptOrder(id: string) {
  const res = await call(`/public/orders/${id}`, { headers: { 'x-store-id': shop.storeId } });
  expect(res.status, res.text).toBe(200);
  return res.json.data.order;
}

describe('the delivery price before the checkout', () => {
  beforeAll(async () => {
    shop = await bootstrapMerchant('dsum-a');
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
    expect(await features()).not.toContain('loyalty');
    await flip(true);
    expect(await features()).toContain('loyalty');
    await flip(false);
    expect(await features()).not.toContain('loyalty');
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
  });

  it('a shop that switched every price off has no price: unset, not free', async () => {
    await setPrices(() => null);
    expect((await summary(shop.storeId)).state).toBe('unset');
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
});
