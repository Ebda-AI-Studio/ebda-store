/** Shopper erasure and the assistant's change cards, on a real StoreDO: their data is blanked in place, found by id; nobody else's record changes. */
import { env, runInDurableObject } from 'cloudflare:test';
import { encodeRpc } from '@ebda-src/repo';
import { expect, it } from 'vitest';
import type { StoreDO } from '../src/cf/store-do/store-do';

const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
const stubFor = (s: string) => e.STORE_DO.get(e.STORE_DO.idFromName(s));
const sql = <T = Record<string, unknown>>(store: string, q: string, ...b: unknown[]) =>
  runInDurableObject(stubFor(store), (_i, s) => s.storage.sql.exec(q, ...b).toArray() as T[]);
const money = async (store: string, name: string, a: object) =>
  (await stubFor(store).moneyOp(store, name, encodeRpc(a))) as { ok: boolean };

const ACC = 'aaaaaaaa-0000-4000-8000-000000000001';
const ORD = 'bbbbbbbb-0000-4000-8000-000000000001';
const CRM = 'cccccccc-0000-4000-8000-000000000001';
const OTHER = 'cccccccc-0000-4000-8000-000000000002';
const ORD2 = 'bbbbbbbb-0000-4000-8000-000000000002';
const erase = (store: string, over: object = {}) =>
  money(store, 'eraseShopper', {
    userId: ACC,
    role: 'customer',
    email: 'shop@example.test',
    phone: '+201011111111',
    emailVerified: true,
    smsPhoneKey: null,
    provenBuyerKey: 'b'.repeat(64),
    actorId: 'system',
    capWindowMs: 86_400_000,
    ...over,
  });

type Row = { label: { ar: string; en: string }; before: unknown; after: unknown };
const r = (label: string, after: unknown, before: unknown = null): Row => ({
  label: { ar: label === 'Customer' ? 'العميل' : label, en: label },
  before,
  after,
});
async function card(
  store: string,
  id: string,
  tool: string,
  args: object,
  rows: Row[],
  o: { restore?: unknown; inverse?: unknown; status?: string } = {}
) {
  const at = Date.now();
  const base = { storeId: store, userId: 'm', tool };
  const call = (op: string, a: unknown) =>
    stubFor(store).smartLayerOp(store, op, JSON.stringify([a]));
  await call('putPreview', {
    ...base,
    id,
    turnId: 't',
    args,
    draft: {
      summary: { ar: `s ${id}`, en: `s ${id}` },
      rows,
      affectedCount: 1,
      etag: 'e',
      payload: { args, restore: o.restore ?? null },
    },
    policy: 'confirm',
    reasons: [],
    undo: 'reversible',
    payloadHash: 'h',
    createdAt: at,
    releaseId: 'r',
    status: o.status ?? 'applied',
  });
  await call('putApplied', {
    ...base,
    id: `do-${id}`,
    previewId: id,
    inverse: o.inverse ?? { tool, args: { x: 1 } },
    undo: 'reversible',
    etagAfter: 'e',
    appliedAt: at,
  });
}
const dump = async (store: string) =>
  Object.fromEntries(
    [
      ...(await sql<{ id: string; status: string; json: string }>(
        store,
        'SELECT id, status, json FROM sl_previews'
      )),
      ...(await sql<{ id: string; json: string }>(store, 'SELECT id, json FROM sl_applied')),
    ].map(x => [x.id, JSON.stringify(x)])
  );

/** `first` / `last`: the name the shopper chose. */
async function world(store: string, first: string, last: string) {
  await money(store, 'cancel', { orderId: 'nope' }); // binds the store
  for (const [id, customer, number] of [
    [ORD, ACC, 'EB-1'],
    [ORD2, OTHER, 'EB-2'],
  ])
    await sql(
      store,
      "INSERT INTO orders (id, store_id, customer_id, order_number, subtotal, total, shipping_address, billing_address, created_at, updated_at) VALUES (?, ?, ?, ?, 1000, 1500, '{}', '{}', 1, 1)",
      id,
      store,
      customer,
      number
    );
  await sql(
    store,
    "INSERT INTO customers (id, store_id, user_id, first_name, last_name, email, phone, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'shop@example.test', '+201011111111', 1, 1)",
    CRM,
    store,
    ACC,
    first,
    last
  );
  const full = `${first} ${last}`;
  // theirs
  await card(store, 'status', 'customer_set_status', { customerId: ACC }, [r('Customer', full)]);
  await card(store, 'ship', 'shipping_book', { orderId: ORD, address: 'PRIVATE-STREET' }, [
    r('Address', 'PRIVATE-STREET'),
  ]);
  await card(
    store,
    'phone-order',
    'order_create_phone',
    { customerName: full, phone: '010 1111-1111', address: 'PRIVATE-HOME', city: 'Giza' },
    [r('Customer', full), r('Address', 'PRIVATE-HOME, Giza')],
    { status: 'open' }
  );
  // a list: their entry goes, the other person's stays
  await card(
    store,
    'group',
    'customer_group_update',
    { groupId: 'g1', customerIds: [CRM, OTHER] },
    [r(full, 'VIP', 'OLD-GROUP'), r(`${first} Other`, 'VIP', 'OLD-GROUP')],
    {
      restore: {
        customers: [
          { id: CRM, name: full, groupId: null },
          { id: OTHER, name: `${first} Other`, groupId: null },
        ],
      },
      inverse: { tool: 'customer_group_update', args: { moves: [{ customerId: CRM }] } },
    }
  );
  // not theirs
  await card(
    store,
    'n-price',
    'product_update_fields',
    { productId: 'p1', name: full, price: '650' },
    [r('Price (EGP)', '650'), r('Name', full)]
  );
  await card(store, 'n-same-first', 'customer_set_status', { customerId: OTHER }, [
    r('Customer', `${first} Other`),
  ]);
  await card(store, 'n-order', 'shipping_book', { orderId: ORD2 }, [r('Address', 'OTHER-STREET')]);
  // the shop's own number, which any shopper could type into their profile
  await card(store, 'n-shop-phone', 'store_settings_update', { phone: '+201011111111' }, [
    r('Phone', '+201011111111'),
  ]);
}

it.each([
  ['mona', 'منى', 'السيد'],
  ['called-price', 'Price', '(EGP)'],
  ['called-like-a-product', 'Gold', 'Ring'],
])(
  '%s: only their own data is blanked, the record of the change stays',
  async (key, first, last) => {
    const store = `erase-cards-${key}`;
    const second = `erase-cards-${key}-b`;
    await world(store, first, last);
    await world(second, first, last);
    const before = await dump(store);
    const beforeSecond = await dump(second);
    expect((await erase(store)).ok).toBe(true);
    const after = await dump(store);

    expect(Object.keys(after).sort()).toEqual(Object.keys(before).sort()); // nothing is deleted
    for (const id of Object.keys(before).filter(k => /^(do-)?n-/.test(k)))
      expect(after[id], id).toBe(before[id]);
    expect(await dump(second)).toEqual(beforeSecond);

    const full = `${first} ${last}`;
    for (const id of ['status', 'ship', 'phone-order', 'group']) {
      for (const gone of [full, 'PRIVATE', '1111-1111', 'Giza'])
        expect(after[id]!.includes(gone), `${id}: ${gone}`).toBe(false);
      const rec = JSON.parse(JSON.parse(after[id]!).json);
      expect([rec.userId, rec.tool, rec.createdAt]).toEqual([
        'm',
        JSON.parse(JSON.parse(before[id]!).json).tool,
        JSON.parse(JSON.parse(before[id]!).json).createdAt,
      ]);
      // it cannot be put back with the erased data
      expect(JSON.parse(JSON.parse(after[`do-${id}`]!).json)).toMatchObject({
        inverse: null,
        undo: 'irreversible',
      });
    }
    expect(after.group).toContain(`${first} Other`);
    expect(JSON.parse(after['phone-order']!).status).toBe('superseded'); // an open card can no longer be confirmed
  }
);

it('an account without e-mail and phone is found by its ids', async () => {
  const store = 'erase-cards-no-contact';
  await world(store, 'منى', 'السيد');
  expect((await erase(store, { email: null, phone: null })).ok).toBe(true);
  const after = await dump(store);
  for (const id of ['status', 'ship', 'group']) expect(after[id]).not.toContain('منى السيد');
  expect(after['phone-order']).toContain('منى السيد'); // no id, no contact to match: the 90-day clean-up removes it
});

it('a number or e-mail the account never proved selects nobody: the other customer keeps their cards and CRM row', async () => {
  const store = 'erase-cards-unproven';
  await world(store, 'منى', 'السيد');
  await sql(
    store,
    "INSERT INTO customers (id, store_id, first_name, last_name, email, phone, created_at, updated_at) VALUES (?, ?, 'Victim', 'Person', 'victim@example.test', '+201099999999', 1, 1)",
    OTHER,
    store
  );
  await card(
    store,
    'v-phone',
    'order_create_phone',
    { customerName: 'Victim Person', phone: '+201099999999', address: 'V', city: 'V' },
    [r('Customer', 'Victim Person')]
  );
  await card(store, 'v-mail', 'order_invoice_email', { to: 'victim@example.test' }, [
    r('E-mail', 'victim@example.test'),
  ]);
  const before = await dump(store);
  const typed = { email: 'victim@example.test', phone: '+201099999999' };
  expect((await erase(store, { ...typed, emailVerified: false, provenBuyerKey: null })).ok).toBe(
    true
  );
  const after = await dump(store);
  for (const id of ['v-phone', 'v-mail', 'do-v-phone', 'do-v-mail', 'n-same-first'])
    expect(after[id], id).toBe(before[id]);
  expect(await sql(store, 'SELECT first_name FROM customers WHERE id = ?', OTHER)).toEqual([
    { first_name: 'Victim' },
  ]);
  // their own, linked row is scrubbed without any contact match
  expect(await sql(store, 'SELECT first_name FROM customers WHERE id = ?', CRM)).toEqual([
    { first_name: 'Erased' },
  ]);
});
