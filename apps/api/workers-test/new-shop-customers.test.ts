/// <reference types="@cloudflare/vitest-pool-workers/types" />
/**
 * A shop created through the merchant's own routes takes shoppers at once: sign-up, confirmation, sign-in, account page, password
 * reset, an order as a guest and as a customer. NOTHING here writes a `customer_auth_cutover.*` row: that is the point. The second
 * shop is one created before creation wrote the marker (its row is removed): it works too, and gets its row.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { bootstrapMerchant, call, type Merchant } from './merchant-fixture';
import { doAuthOp } from './do-read';

const e = env as unknown as {
  PLATFORM_DB: {
    prepare(sql: string): {
      bind(...v: unknown[]): {
        run(): Promise<unknown>;
        all<T>(): Promise<{ results: T[] }>;
      };
    };
  };
};
const PW = 'Sh0pper!Passw0rd-x';
const PW2 = 'Sh0pper!Passw0rd-y';
const ADDRESS = {
  firstName: 'Mona',
  lastName: 'Adel',
  address1: '1 Test St',
  city: 'Cairo',
  phone: '+201012345678',
  country: 'EG',
};
const sha = async (s: string) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))]
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
const markers = async () =>
  (
    await e.PLATFORM_DB.prepare('SELECT key FROM system_settings WHERE key LIKE ?')
      .bind('customer_auth_cutover.%')
      .all<{ key: string }>()
  ).results.map(r => r.key);
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  call(path, { method: 'POST', body, headers });

async function order(shop: Merchant, productId: string, token?: string) {
  const headers = {
    'x-store-id': shop.storeId,
    'x-session-id': `sess-${crypto.randomUUID()}`,
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
  const add = await post('/public/cart/items', { productId, quantity: 1 }, headers);
  expect(add.status, add.text).toBeLessThan(300);
  return post('/public/orders', { paymentMethod: 'cod', shippingAddress: ADDRESS }, headers);
}

describe('shoppers of a newly created shop', () => {
  let shop: Merchant;
  let older: Merchant;
  let productId = '';
  let token = '';
  const email = 'first-shopper@exit-test.invalid';

  beforeAll(async () => {
    shop = await bootstrapMerchant('new-shop');
    older = await bootstrapMerchant('older-shop', { live: false, look: false });
    const p = await call(`/stores/${shop.storeId}/products`, {
      method: 'POST',
      token: shop.token,
      body: { name: 'First product', price: 1000, status: 'active', inventory: 10 },
    });
    expect(p.status, p.text).toBe(201);
    productId = (p.json.data.product ?? p.json.data).id;
  }, 120_000);

  it('creating the shop writes its own marker, and no global one exists', async () => {
    const keys = await markers();
    expect(keys).toContain(`customer_auth_cutover.${shop.storeId}`);
    expect(keys).not.toContain('customer_auth_cutover.__all');
  });

  it('sign-up, confirmation, sign-in and the account page', async () => {
    const reg = await post('/auth/register', {
      email,
      password: PW,
      name: 'Mona Adel',
      storeId: shop.storeId,
    });
    expect(reg.status, reg.text).toBe(200);
    // the mailed link is random: put one we know next to it, for the account the route just made
    const found = (await doAuthOp(shop.storeId, 'search', { q: email })) as { json: string };
    const userId = (JSON.parse(found.json) as Array<{ id: string }>)[0]!.id;
    const link = `${shop.storeId}~${'a'.repeat(64)}`;
    const put = await doAuthOp(shop.storeId, 'importRows', {
      table: '_cauth_tokens',
      rows: [['known', await sha(link), userId, 'email', Date.now() + 3_600_000, null, Date.now()]],
    });
    expect(put).toMatchObject({ ok: true });
    const verified = await post('/auth/verify-email', { token: link });
    expect(verified.status, verified.text).toBe(200);
    const login = await post('/auth/login', { email, password: PW, storeId: shop.storeId });
    expect(login.status, login.text).toBe(200);
    token = login.json.data.accessToken;
    const me = await call('/auth/me', { token });
    expect(me.status, me.text).toBe(200);
    expect(me.text).toContain(email);
  });

  it('an order as a guest and as the signed-in customer', async () => {
    const guest = await order(shop, productId);
    expect(guest.status, guest.text).toBeLessThan(300);
    const signedIn = await order(shop, productId, token);
    expect(signedIn.status, signedIn.text).toBeLessThan(300);
  });

  it('password reset: the new password signs in, the old one does not', async () => {
    const asked = await post('/auth/forgot-password', { email, storeId: shop.storeId });
    expect(asked.status, asked.text).toBe(200);
    const link = `${shop.storeId}~${'b'.repeat(64)}`;
    await doAuthOp(shop.storeId, 'requestReset', {
      email,
      tokenHash: await sha(link),
      rowId: 'known-reset',
      expiresAt: Date.now() + 3_600_000,
    });
    const reset = await post('/auth/reset-password', { token: link, password: PW2 });
    expect(reset.status, reset.text).toBe(200);
    const login = (password: string) =>
      post('/auth/login', { email, password, storeId: shop.storeId });
    expect((await login(PW)).status).toBe(401);
    expect((await login(PW2)).status).toBe(200);
  });

  it('a shop created before creation wrote the marker takes two sign-ups at once and gets one row', async () => {
    const key = `customer_auth_cutover.${older.storeId}`;
    await e.PLATFORM_DB.prepare('DELETE FROM system_settings WHERE key = ?').bind(key).run();
    const regs = await Promise.all(
      [email, 'second-shopper@exit-test.invalid'].map(address =>
        post('/auth/register', {
          email: address,
          password: PW,
          name: 'Mona Adel',
          storeId: older.storeId,
        })
      )
    );
    for (const reg of regs) expect(reg.status, reg.text).toBe(200);
    expect((await markers()).filter(k => k === key)).toHaveLength(1);
  });

  it('a shop row with nothing behind it is refused with a clear 503, never an empty customer list', async () => {
    const id = crypto.randomUUID();
    await e.PLATFORM_DB.prepare(
      "INSERT INTO stores (id, name, slug, owner_id, storage_backend, status) VALUES (?, 'Hollow', 'hollow-shop', 'owner-h', 'do', 'active')"
    )
      .bind(id)
      .run();
    const login = await post('/auth/login', { email, password: PW, storeId: id });
    expect(login.status, login.text).toBe(503);
    expect(login.json.error.code).toBe('CUSTOMER_ACCOUNTS_NOT_MOVED');
    expect(await markers()).not.toContain(`customer_auth_cutover.${id}`);
  });
});
