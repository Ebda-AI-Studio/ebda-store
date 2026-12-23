/// <reference types="@cloudflare/vitest-pool-workers/types" />
/**
 * A shop created through the merchant's own routes takes shoppers at once: sign-up, confirmation, sign-in, account page, password
 * reset, an order as a guest and as a customer. NOTHING here writes a `customer_auth_cutover.*` row: that is the point. The second
 * shop is one created before creation wrote the marker (its row is removed): it works too, and gets its row. The last group is a shop
 * whose data was moved in and whose accounts were not: shoppers get a clear 503, everything that needs no account goes on.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { bootstrapMerchant, call, type Merchant, type Res } from './merchant-fixture';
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
  STORE_DO: {
    idFromName(n: string): unknown;
    get(id: unknown): { fetch(u: string, i?: RequestInit): Promise<Response> };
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

async function order(
  shop: Merchant,
  productId: string,
  token?: string,
  {
    phone = ADDRESS.phone,
    ...notes
  }: { phone?: string; notes?: string; customerNotes?: string } = {}
) {
  const headers = {
    'x-store-id': shop.storeId,
    'x-session-id': `sess-${crypto.randomUUID()}`,
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
  const add = await post('/public/cart/items', { productId, quantity: 1 }, headers);
  expect(add.status, add.text).toBeLessThan(300);
  return post(
    '/public/orders',
    { paymentMethod: 'cod', shippingAddress: { ...ADDRESS, phone }, ...notes },
    headers
  );
}
const orderIdOf = (r: Res): string => r.json.data.order?.id ?? r.json.data.id;

async function addProduct(shop: Merchant): Promise<string> {
  const p = await call(`/stores/${shop.storeId}/products`, {
    method: 'POST',
    token: shop.token,
    body: { name: 'First product', price: 1000, status: 'active', inventory: 10 },
  });
  expect(p.status, p.text).toBe(201);
  return (p.json.data.product ?? p.json.data).id;
}

const accounts = async (storeId: string, email: string) =>
  JSON.parse(
    ((await doAuthOp(storeId, 'search', { q: email })) as { json: string }).json
  ) as Array<{
    id: string;
  }>;
const signIn = (storeId: string, email: string, password: string) =>
  post('/auth/login', { email, password, storeId });

/** Sign-up, confirmation and sign-in through the routes. `c` (one hex digit) makes the known link unique in its shop. */
async function newShopper(storeId: string, email: string, password: string, c: string) {
  const reg = await post('/auth/register', { email, password, name: 'Mona Adel', storeId });
  expect(reg.status, reg.text).toBe(200);
  // the mailed link is random: put one we know next to it, for the account the route just made
  const id = (await accounts(storeId, email))[0]!.id;
  const link = `${storeId}~${c.repeat(64)}`;
  const put = await doAuthOp(storeId, 'importRows', {
    table: '_cauth_tokens',
    rows: [[`known-${c}`, await sha(link), id, 'email', Date.now() + 3_600_000, null, Date.now()]],
  });
  expect(put).toMatchObject({ ok: true });
  const verified = await post('/auth/verify-email', { token: link });
  expect(verified.status, verified.text).toBe(200);
  const login = await signIn(storeId, email, password);
  expect(login.status, login.text).toBe(200);
  // `call` sends a browser Origin, so the session is the HttpOnly `token` cookie and the body carries no token (sessionAnswerData).
  expect(login.json.data).not.toHaveProperty('accessToken');
  const cookie = login.headers.getSetCookie().find(c => c.startsWith('token='));
  expect(cookie, 'the login set the token cookie').toBeTruthy();
  return { id, token: cookie!.slice('token='.length).split(';')[0]! };
}

async function resetPassword(storeId: string, email: string, password: string, c: string) {
  const asked = await post('/auth/forgot-password', { email, storeId });
  expect(asked.status, asked.text).toBe(200);
  const link = `${storeId}~${c.repeat(64)}`;
  await doAuthOp(storeId, 'requestReset', {
    email,
    tokenHash: await sha(link),
    rowId: `known-reset-${c}`,
    expiresAt: Date.now() + 3_600_000,
  });
  const reset = await post('/auth/reset-password', { token: link, password });
  expect(reset.status, reset.text).toBe(200);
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
    productId = await addProduct(shop);
  }, 120_000);

  it('creating the shop writes its own marker, and no global one exists', async () => {
    const keys = await markers();
    expect(keys).toContain(`customer_auth_cutover.${shop.storeId}`);
    expect(keys).not.toContain('customer_auth_cutover.__all');
  });

  it('sign-up, confirmation, sign-in and the account page', async () => {
    token = (await newShopper(shop.storeId, email, PW, 'a')).token;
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

  it("the shopper's data export: their own note and the delivery day, never the internal notes", async () => {
    const pick = 'Today, Lunch (12:00 PM–2:00 PM)';
    // their own account and number: a contact may hold two open cash orders
    const { token } = await newShopper(shop.storeId, 'noted@exit-test.invalid', PW, 'e');
    const phone = '+201012345699';
    const own = await order(shop, productId, token, {
      phone,
      notes: `Delivery: ${pick}\nring twice`,
      customerNotes: 'ring twice',
    });
    // as stored before the two were kept apart: nobody can tell this text from a staff note, so it stays hidden
    const old = await order(shop, productId, token, {
      phone,
      notes: `Delivery: ${pick}\nold text`,
    });
    for (const placed of [own, old]) expect(placed.status, placed.text).toBeLessThan(300);

    const res = await call('/auth/me/export', { token });
    expect(res.status, res.text).toBe(200);
    const rows = JSON.parse(res.text).store.orders as Array<Record<string, unknown>>;
    const row = (r: Res) => rows.find(o => o.id === orderIdOf(r));
    expect(row(own)).toMatchObject({
      notes: null,
      delivery_line: pick,
      customer_notes: 'ring twice',
    });
    expect(row(old)).toMatchObject({ notes: null, delivery_line: pick, customer_notes: null });
    expect(res.text).not.toContain('old text');
  });

  it('password reset: the new password signs in, the old one does not', async () => {
    await resetPassword(shop.storeId, email, PW2, 'b');
    expect((await signIn(shop.storeId, email, PW)).status).toBe(401);
    expect((await signIn(shop.storeId, email, PW2)).status).toBe(200);
  });

  it('two shops, the same email: accounts, sign-in, reset, account page, orders and erasure stay apart', async () => {
    const same = 'same-shopper@exit-test.invalid';
    const other = await bootstrapMerchant('second-shop');
    const otherProduct = await addProduct(other);
    const a = await newShopper(shop.storeId, same, PW, 'c');
    const b = await newShopper(other.storeId, same, PW2, 'c');
    expect(a.id).not.toBe(b.id);
    expect((await signIn(other.storeId, same, PW)).status).toBe(401);
    expect((await signIn(shop.storeId, same, PW2)).status).toBe(401);

    for (const [mine, theirs] of [
      [a, b],
      [b, a],
    ] as const) {
      const me = await call('/auth/me', { token: mine.token });
      expect(me.status, me.text).toBe(200);
      expect(me.text).toContain(mine.id);
      expect(me.text).not.toContain(theirs.id);
    }

    const placed = await order(other, otherProduct, b.token);
    expect(placed.status, placed.text).toBeLessThan(300);
    const orderId = orderIdOf(placed);
    const ordersAtB = (token: string) =>
      call('/public/orders', { token, headers: { 'x-store-id': other.storeId } });
    expect((await ordersAtB(b.token)).text).toContain(orderId);
    expect((await ordersAtB(a.token)).text).not.toContain(orderId);
    const meAtB = await call('/auth/me', {
      token: a.token,
      headers: { 'x-store-id': other.storeId },
    });
    expect(meAtB.text).not.toContain(b.id);

    const erase = await call(`/stores/${other.storeId}/customers/${a.id}/erase`, {
      method: 'POST',
      token: other.token,
      body: {},
    });
    expect(erase.status, erase.text).toBe(404);
    expect((await accounts(shop.storeId, same)).map(u => u.id)).toEqual([a.id]);

    const PW3 = 'Sh0pper!Passw0rd-z';
    await resetPassword(shop.storeId, same, PW3, 'd');
    expect((await signIn(shop.storeId, same, PW3)).status).toBe(200);
    expect((await signIn(other.storeId, same, PW3)).status).toBe(401);
    expect((await signIn(other.storeId, same, PW2)).status).toBe(200);
  }, 120_000);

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

describe('a shop whose data was moved in and whose accounts were not', () => {
  let moved: Merchant;
  let productId = '';
  let orderId = '';
  const email = 'moved-shopper@exit-test.invalid';

  beforeAll(async () => {
    moved = await bootstrapMerchant('moved-shop', {
      afterCreate: async id => {
        // the real import surface of the StoreDO: a page leaves its ledger row (no rows needed), as the data move did
        const page = await e.STORE_DO.get(e.STORE_DO.idFromName(id)).fetch(
          `https://api.ebda.app/cutover/stores/${id}/__import`,
          {
            method: 'POST',
            body: JSON.stringify({
              batch: 'moved-shop-1',
              table: 'store_profile',
              page: 0,
              columns: ['store_id', 'name'],
              pk: ['store_id'],
            }),
          }
        );
        expect(page.status, await page.text()).toBe(200);
        await e.PLATFORM_DB.prepare('DELETE FROM system_settings WHERE key = ?')
          .bind(`customer_auth_cutover.${id}`)
          .run();
      },
    });
    productId = await addProduct(moved);
  }, 120_000);

  it('a guest still orders, and the merchant still sees it: list, detail, returns; the product page opens', async () => {
    const guest = await order(moved, productId);
    expect(guest.status, guest.text).toBeLessThan(300);
    orderId = orderIdOf(guest);
    const merchant = (path: string) =>
      call(`/stores/${moved.storeId}${path}`, { token: moved.token });
    const list = await merchant('/orders');
    expect(list.status, list.text).toBe(200);
    expect(list.text).toContain(orderId);
    const detail = await merchant(`/orders/${orderId}`);
    expect(detail.status, detail.text).toBe(200);
    const returns = await merchant('/returns/admin/list'); // `/returns` is the shopper's own list
    expect(returns.status, returns.text).toBe(200);
    const page = await call(`/public/products/${productId}`, {
      headers: { 'x-store-id': moved.storeId },
    });
    expect(page.status, page.text).toBe(200);
  });

  it('sign-up, sign-in and setting a new password answer a clear 503; no account and no marker appear', async () => {
    for (const r of [
      await post('/auth/register', {
        email,
        password: PW,
        name: 'Mona Adel',
        storeId: moved.storeId,
      }),
      await signIn(moved.storeId, email, PW),
      await post('/auth/reset-password', {
        token: `${moved.storeId}~${'e'.repeat(64)}`,
        password: PW2,
      }),
    ]) {
      expect(r.status, r.text).toBe(503);
      expect(r.json.error.code).toBe('CUSTOMER_ACCOUNTS_NOT_MOVED');
    }
    // asking for a reset link answers the same words whatever happens behind it (no address can be probed): unchanged here
    const asked = await post('/auth/forgot-password', { email, storeId: moved.storeId });
    const elsewhere = await post('/auth/forgot-password', { email: 'nobody@exit-test.invalid' });
    expect(asked.status, asked.text).toBe(200);
    expect(asked.text).toBe(elsewhere.text);
    expect(await accounts(moved.storeId, email)).toEqual([]);
    expect(await markers()).not.toContain(`customer_auth_cutover.${moved.storeId}`);
  });

  it('no other merchant screen is refused because the accounts are missing', async () => {
    const refused: string[] = [];
    for (const path of [
      '/customers/search?q=mona',
      '/abandoned-carts',
      '/wallets',
      '/shipments',
      '/analytics/dashboard',
      '/analytics/recent-orders',
      '/analytics/customers',
      '/analytics/sales',
    ]) {
      const r = await call(`/stores/${moved.storeId}${path}`, { token: moved.token });
      if (r.status !== 200) refused.push(`${path} ${r.status}`);
    }
    expect(refused).toEqual([]);
    // The customers list itself needs the accounts: it fails, it is never shown as an empty list.
    const customers = await call(`/stores/${moved.storeId}/customers`, { token: moved.token });
    expect(customers.status, customers.text).toBeGreaterThanOrEqual(500);
  });
});
