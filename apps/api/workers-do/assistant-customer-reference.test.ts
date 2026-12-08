// @runtime: workers
/**
 * "Show me this customer": the reference a row of list_customers carries opens that customer with get_customer, through the engine's own check
 * (validateCall) and then the tool, in two shops on real StoreDOs. The other shop's reference is refused by the check, and by the tool alone.
 */
import { beforeAll, expect, it, vi } from 'vitest';

vi.mock('../src/services/feature.service', async orig => {
  const real = await orig<typeof import('../src/services/feature.service')>();
  real.featureService.isFeatureEnabled = (async () => true) as never;
  return real;
});

import { runWithRequestDb } from '@ebda/database';
import { validateCall, type TurnCtx } from '@ebda/shared/smart-layer';
import { configureIdentityClient } from '../src/lib/identity-client';
import { storeAdapter } from '../src/smart-layer/adapter';
import { loadStoreRegistry } from '../src/smart-layer/registry';
import { idOf, readStore, seedWorld } from './assistant-world';
import { FIXED, idTarget, outsideRecords } from './assistant-card-cases';

await loadStoreRegistry(() => import('../src/cf/modules/assistant-registry.mjs'));

type Row = { customerRef: string; name: string | null; isGuest: boolean };
const shopOf = (store: string, phone: string) => {
  const ctx = {
    product: 'store',
    storeId: store,
    userId: idTarget.owner,
    role: 'store_admin',
    locale: 'ar',
    now: Date.now(),
    conversationId: 'c1',
    authTime: Math.floor(Date.now() / 1000),
    releaseId: 'r1',
  } as TurnCtx;
  const adapter = storeAdapter({ storeId: store, ai: { run: async () => ({}) } });
  const tool = (name: string) => adapter.tools().find(t => t.name === name)!;
  const inShop = <T>(fn: () => Promise<T>) =>
    runWithRequestDb(() => outsideRecords(store) as never, fn);
  return {
    store,
    phone,
    email: `mona.${phone}@example.test`,
    list: async () =>
      (
        (await inShop(() => tool('list_customers').read!(ctx, {} as never))) as {
          customers: Row[];
        }
      ).customers,
    check: (customerId: string) =>
      inShop(() => validateCall(adapter, ctx, tool('get_customer'), { customerId })),
    get: (customerId: string) =>
      inShop(() => tool('get_customer').read!(ctx, { customerId } as never)) as Promise<
        Record<string, unknown>
      >,
  };
};
const A = shopOf('33333333-3333-4333-8333-333333333333', '01012345678');
const B = shopOf('44444444-4444-4444-8444-444444444444', '01187654321');

/** Order 1 belongs to a shopper's account, order 2 to a guest with a phone and an address, a copy of it to a guest without any contact. */
async function buyers(s: typeof A) {
  await readStore(
    s.store,
    'UPDATE orders SET customer_id = ? WHERE id = ?',
    idOf('_cauth_users'),
    idOf('orders', 1)
  );
  const contact = {
    firstName: 'Mona',
    lastName: s.phone.slice(-4),
    phone: s.phone,
    email: s.email,
  };
  await readStore(
    s.store,
    'UPDATE orders SET customer_id = NULL, shipping_address = ? WHERE id = ?',
    JSON.stringify({ ...contact, address1: '7 Secret Street', city: 'Cairo' }),
    idOf('orders', 2)
  );
  const [row] = await readStore(s.store, 'SELECT * FROM orders WHERE id = ?', idOf('orders', 2));
  const copy: Record<string, unknown> = {
    ...row,
    id: idOf('orders', 3),
    order_number: `ORD-NOCONTACT-${s.phone.slice(-4)}`,
    shipping_address: '{}',
  };
  for (const k of Object.keys(copy)) if (/idempotency|token/.test(k)) copy[k] = null;
  const keys = Object.keys(copy);
  await readStore(
    s.store,
    `INSERT INTO orders (${keys.map(k => `"${k}"`).join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`,
    ...keys.map(k => copy[k])
  );
}
const guestWithPhone = (rows: Row[]) => rows.find(r => r.customerRef?.startsWith('GUEST:'))!;

beforeAll(async () => {
  configureIdentityClient(
    new Proxy(
      {},
      { get: (_t, op) => async () => (/s$|Brief$/.test(String(op)) ? [] : null) }
    ) as never
  );
  for (const s of [A, B]) {
    await seedWorld(s.store, FIXED);
    await buyers(s);
  }
}, 120_000);

it.each([A, B])('every customer of the list opens by its reference: $store', async s => {
  const rows = await s.list();
  expect(rows.filter(r => !r.isGuest).length, 'an account').toBeGreaterThan(0);
  expect(guestWithPhone(rows), 'a guest with a phone').toBeTruthy();
  expect(
    rows.filter(r => r.customerRef?.startsWith('guest:')),
    'a guest without contact details'
  ).toHaveLength(1);
  for (const row of rows) {
    expect(await s.check(row.customerRef), String(row.name)).toEqual({
      ok: true,
      args: { customerId: row.customerRef },
    });
    expect(await s.get(row.customerRef)).toMatchObject({
      customerRef: row.customerRef,
      name: row.name,
      isGuest: row.isGuest,
    });
  }
});

it('neither the list nor the customer shows the phone, the mail address or the street', async () => {
  const rows = await A.list();
  const text = JSON.stringify([rows, await A.get(guestWithPhone(rows).customerRef)]);
  expect(text).toContain('Mona');
  for (const secret of [A.phone, A.email, 'Secret Street']) expect(text).not.toContain(secret);
});

it('the reference of the other shop is refused by the check, and by the tool alone', async () => {
  const ref = guestWithPhone(await B.list()).customerRef;
  expect(await B.check(ref)).toMatchObject({ ok: true });
  expect(await A.check(ref)).toMatchObject({ ok: false, error: 'unknown_ref' });
  await expect(A.get(ref)).rejects.toThrow('tool refused');
});

it('an invented reference and a plain phone number are refused the same way', async () => {
  for (const ref of [`GUEST:${'0'.repeat(64)}`, A.phone, A.email]) {
    expect(await A.check(ref), ref).toMatchObject({ ok: false, error: 'unknown_ref' });
    await expect(A.get(ref)).rejects.toThrow('tool refused');
  }
});
