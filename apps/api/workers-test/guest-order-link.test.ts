/// <reference types="@cloudflare/vitest-pool-workers/types" />
import { beforeAll, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { bootstrapMerchant, call, type Merchant } from './merchant-fixture';

const db = (
  env as unknown as {
    PLATFORM_DB: { prepare(sql: string): { bind(...v: unknown[]): { run(): Promise<unknown> } } };
  }
).PLATFORM_DB;
const OWN_DOMAIN = 'guest-link-shop.example.com';

// The whole guest path on the built Worker, on both kinds of host: cart, POST /public/orders (answers the order's view token),
// /payments/create, then the thank-you page's GET with that token, which must answer the signed status link; the link must open the
// order. An order id alone must reveal nothing.
describe('a guest order answers its status link to the holder of its view token only', () => {
  let m: Merchant;
  let productId: string;
  beforeAll(async () => {
    m = await bootstrapMerchant('guest-link', { look: false });
    const p = await call(`/stores/${m.storeId}/products`, {
      method: 'POST',
      token: m.token,
      body: { name: 'Link ring', price: 96000, inventory: 50, status: 'active' },
    });
    expect(p.status, p.text).toBe(201);
    productId = (p.json.data.product ?? p.json.data).id;
    await db
      .prepare("UPDATE stores SET domain = ?1, domain_status = 'active' WHERE id = ?2")
      .bind(OWN_DOMAIN, m.storeId)
      .run();
  }, 120_000);

  let n = 0;
  // the free store suffix of this test environment (its `myebda.com` zone flag is off: store-zone-myebda.test.ts covers that host)
  async function guestOrder(host = `${m.slug}.ebda.app`) {
    // no x-store-id: it would win over the host, and the host is what this test is about
    const headers = {
      'x-store-domain': host,
      'x-session-id': `sess-guest-link-${++n}`,
    };
    const add = await call('/public/cart/items', {
      method: 'POST',
      headers,
      body: { productId, quantity: 1 },
    });
    expect(add.status, add.text).toBeLessThan(300);
    const placed = await call('/public/orders', {
      method: 'POST',
      headers,
      body: {
        paymentMethod: 'cod',
        shippingAddress: {
          firstName: 'Test',
          lastName: 'Guest',
          address1: '1 Test St',
          city: 'Cairo',
          phone: `+2010${String(7_100_000 + n).padStart(8, '0')}`,
          country: 'EG',
        },
      },
    });
    expect(placed.status, placed.text).toBe(201);
    const id: string = placed.json.data.order.id;
    const pay = await call('/payments/create', {
      method: 'POST',
      headers,
      body: { orderId: id, provider: 'cod' },
    });
    expect(pay.status, pay.text).toBe(200);
    return { id, headers, viewToken: placed.json.data.viewToken as string | undefined };
  }
  const read = (o: { id: string; headers: Record<string, string> }, token?: string) =>
    call(`/public/orders/${o.id}`, {
      headers: { ...o.headers, ...(token ? { 'x-order-view-token': token } : {}) },
    });

  it.each([
    ['the store address', () => `${m.slug}.ebda.app`],
    ['its own domain', () => OWN_DOMAIN],
  ])(
    'on %s: the order answers its view token, the token the link, the link the order',
    async (_n, at) => {
      const host = at();
      const o = await guestOrder(host);
      expect(o.viewToken, 'POST /public/orders hands the guest a view token').toBeTruthy();
      const page = await read(o, o.viewToken);
      expect(page.status, page.text).toBe(200);
      const link = page.json.data.statusToken as string | undefined;
      expect(link, 'the thank-you page gets the signed link').toBeTruthy();
      // the page /o/<token> names the store by its host only
      const opened = await call(`/public/order-status/${encodeURIComponent(link!)}`, {
        headers: { 'x-store-domain': host },
      });
      expect(opened.status, opened.text).toBe(200);
      expect(opened.text).not.toContain('1 Test St');
    }
  );

  it('the order id alone, or the token of another order, gets no link and a masked address', async () => {
    const a = await guestOrder();
    const b = await guestOrder();
    for (const token of [undefined, b.viewToken]) {
      const r = await read(a, token);
      expect(r.json.data.statusToken).toBeUndefined();
      expect(r.text).not.toContain('1 Test St');
    }
  });
});
