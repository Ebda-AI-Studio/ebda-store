/// <reference types="@cloudflare/vitest-pool-workers/types" />
/**
 * What a new shop owner saves and prints, on the BUILT Worker:
 *  - an area without a delivery price is refused by the API, a 0 sent on purpose is free delivery;
 *  - the Arabic invoice carries our own font: the font module is loaded under its deployed name (a wrong name would only show as
 *    a plain system font).
 *
 * Run: npm run -w apps/api cf:dry-run && npx vitest run --config vitest.workers.config.mts workers-test/first-shop-money.test.ts
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { bootstrapMerchant, call, type Merchant } from './merchant-fixture';

const e = env as unknown as {
  E2E_DB: string;
  PLATFORM_DB: { prepare(sql: string): { bind(...v: unknown[]): { run(): Promise<unknown> } } };
};

let shop: Merchant;

describe.skipIf(e.E2E_DB === '1')('a new shop: delivery prices and the Arabic invoice', () => {
  beforeAll(async () => {
    shop = await bootstrapMerchant('fsmoney', {
      look: false,
      // the printable invoice is a feature of the higher plans
      afterCreate: async storeId => {
        await e.PLATFORM_DB.prepare(
          'INSERT OR REPLACE INTO store_features (id, store_id, feature_key, enabled, enabled_at) VALUES (?1, ?2, ?3, 1, ?4)'
        )
          .bind('fsmoney-invoicing', storeId, 'accounting.invoicing', Date.now())
          .run();
      },
    });
  }, 120_000);

  it('the Arabic invoice carries our font, the English one does not, and neither asks Google', async () => {
    const product = await call(`/stores/${shop.storeId}/products`, {
      method: 'POST',
      token: shop.token,
      body: { name: 'Linen dress', price: 125000, status: 'active', inventory: 5 },
    });
    const productId: string = product.json?.data?.product?.id ?? product.json?.data?.id;
    expect(productId, product.text.slice(0, 300)).toBeTruthy();
    const headers = { 'x-store-id': shop.storeId, 'x-session-id': 'sess-fsmoney-1' };
    const line = await call('/public/cart/items', {
      method: 'POST',
      headers,
      body: { productId, quantity: 1 },
    });
    expect(line.status, line.text.slice(0, 300)).toBeLessThan(300);
    const placed = await call('/public/orders', {
      method: 'POST',
      headers,
      body: {
        paymentMethod: 'cod',
        shippingAddress: {
          firstName: 'Nour',
          lastName: 'Test',
          address1: '1 Test St',
          city: 'Cairo',
          phone: '+201000000101',
          country: 'EG',
        },
      },
    });
    const orderId: string = placed.json?.data?.order?.id ?? placed.json?.data?.id;
    expect(orderId, placed.text.slice(0, 300)).toBeTruthy();

    const invoice = (locale: string) =>
      call(`/stores/${shop.storeId}/orders/${orderId}/invoice?locale=${locale}`, {
        token: shop.token,
      });
    // three at once on a cold module, then one more: every request gets the font
    const all = await Promise.all([invoice('ar'), invoice('ar'), invoice('ar')]);
    const ar = await invoice('ar');
    for (const r of [...all, ar]) {
      expect(r.status, r.text.slice(0, 300)).toBe(200);
      expect(r.text.match(/url\(data:font\/woff2;base64,/g)).toHaveLength(3);
    }
    const en = await invoice('en');
    expect(en.status).toBe(200);
    expect(en.text).not.toContain('@font-face');
    expect(ar.text + en.text).not.toMatch(/googleapis|gstatic/);
  }, 60_000);

  it('an area needs a delivery price: none is refused and nothing is stored, 0 on purpose is free', async () => {
    const S = `/stores/${shop.storeId}/shipping/area-rates`;
    const rate = {
      governorate: 'Cairo',
      governorateAr: 'القاهرة',
      area: 'Maadi',
      areaAr: 'المعادي',
      isActive: true,
    };
    const put = (deliveryFee?: unknown) =>
      call(`${S}/bulk`, {
        method: 'PUT',
        token: shop.token,
        body: { rates: [deliveryFee === undefined ? rate : { ...rate, deliveryFee }] },
      });
    const stored = async () =>
      (await call(S, { token: shop.token })).json.data.rates as Array<{
        id: string;
        deliveryFee: number;
        isActive: boolean;
      }>;
    for (const bad of [undefined, null, '', '0', -5]) {
      const r = await put(bad);
      expect(r.status, `${JSON.stringify(bad)} ${r.text.slice(0, 200)}`).toBe(400);
    }
    expect(await stored()).toEqual([]);

    expect((await put(0)).status).toBe(200);
    const [free] = await stored();
    expect(free).toMatchObject({ deliveryFee: 0, isActive: true });
    // a stored free area is opened and saved again as it is
    expect((await put(free.deliveryFee)).status).toBe(200);
    const emptied = await call(`${S}/${free.id}`, {
      method: 'PATCH',
      token: shop.token,
      body: { deliveryFee: null },
    });
    expect(emptied.status).toBe(400);
    expect((await stored())[0].deliveryFee).toBe(0);

    // the file import: an empty cell is a row error, a written 0 is free
    const imported = await call(`${S}/import`, {
      method: 'POST',
      token: shop.token,
      body: {
        rows: [
          { area: 'Zamalek', deliveryFee: '' },
          { area: 'Maadi', deliveryFee: '0' },
        ],
        dryRun: false,
      },
    });
    expect(imported.status, imported.text.slice(0, 300)).toBe(200);
    expect(imported.text).toContain('invalid delivery fee');
    expect(await stored()).toHaveLength(1);
  }, 60_000);
});
