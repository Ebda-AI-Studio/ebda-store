import { beforeAll, describe, expect, it, vi } from 'vitest';
import { env, applyD1Migrations, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';
import { TEST_PASSWORD_HASH } from '../workers-test/fixtures/test-password-hash';

// The customer's "shipped" mail on a store served by its Durable Object, for a GUEST order (no customer row: the address the
// shopper typed at checkout is the only place the email lives). Real StoreDO + real D1 directory + real EmailService templates;
// only the outbound queue, the other fan-out consumers and the Postgres-backed store read are replaced.
const sent = vi.hoisted(() => ({
  mails: [] as Array<{ to: unknown; subject: string; html: string }>,
}));
vi.mock('../src/services/email-queue.service', () => ({
  SKIPPED_INVALID_RECIPIENT_ID: 'skipped-invalid-recipient',
  emailQueue: {
    enqueue: vi.fn(
      async (_storeId: string | null, o: { to: unknown; subject: string; html: string }) => {
        sent.mails.push(o);
        return 'queued';
      }
    ),
  },
}));
vi.mock('../src/services/notification-dispatcher.service', () => ({
  notificationDispatcher: { dispatch: vi.fn(async () => undefined) },
}));
vi.mock('../src/services/socket.service', () => ({
  socketService: { orderStatusNotification: vi.fn() },
}));
vi.mock('../src/services/loyalty.service', () => ({ LoyaltyService: {} }));
vi.mock('../src/services/affiliate.service', () => ({ affiliateService: {} }));
vi.mock('../src/lib/inngest/client', () => ({
  inngest: { send: vi.fn(async () => undefined), createFunction: () => ({}) },
}));
vi.mock('@ebda/database', async orig => {
  const real = await orig<typeof import('@ebda/database')>();
  const store = {
    id: 'x',
    name: 'Amelia',
    nameAr: 'أميليا',
    logo: null,
    theme: null,
    look: null,
    template: null,
    email: null,
    phone: null,
    address: null,
    settings: {},
    domain: null,
    emailSenderLocalPart: 'orders',
    emailDomainStatus: null,
  };
  return {
    ...real,
    withStore: vi.fn(async (_id: string, fn: (tx: unknown) => unknown) =>
      fn({ store: { findUnique: async () => store } })
    ),
  };
});

import '../src/lib/store-scope-resolver';
import { handleOrderStatusChanged } from '../src/lib/inngest/functions/order-status-changed';
import { OrderService } from '../src/services/order.service';

const e = env as unknown as {
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: DurableObjectNamespace<StoreDO>;
};
type Answer = { ok: true; json: string } | { ok: false; code: string; status: number };
const passThrough = { run: <T>(_id: string, fn: () => Promise<T>): Promise<T> => fn() };

const seeded = new Set<string>();
async function guestOrder(
  store: string,
  locale: 'en' | 'ar',
  paymentMethod = 'cod',
  email: string | undefined = 'guest@example.com',
  customerId?: string,
  walletAmount?: number
) {
  const stub = e.STORE_DO.get(e.STORE_DO.idFromName(store));
  await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never).catch(
    () => undefined
  );
  const now = Date.now();
  await e.PLATFORM_DB.prepare(
    "INSERT OR IGNORE INTO stores (id, name, slug, owner_id, storage_backend, status, created_at, updated_at) VALUES (?1, 'Amelia', ?1, 'owner', 'do', 'active', ?2, ?2)"
  )
    .bind(store, now)
    .run();
  if (!seeded.has(store))
    await stub.seed({
      store: {
        id: store,
        slug: store,
        name: store,
        currency: 'EGP',
        createdAt: now,
        updatedAt: now,
      },
      products: [
        {
          id: 'p1',
          storeId: store,
          name: 'Widget',
          slug: 'widget',
          price: 1000,
          inventory: 50,
          status: 'active',
          hasVariants: false,
          createdAt: now,
          updatedAt: now,
        },
      ],
    });
  seeded.add(store);
  const a = (await stub.moneyOp(
    store,
    'createOrder',
    encodeRpc({
      lines: [{ productId: 'p1', quantity: 1 }],
      ...(customerId ? { customerId } : {}),
      ...(walletAmount ? { walletAmount } : {}),
      locale,
      paymentMethod,
      shippingAddress: {
        firstName: 'Guest',
        lastName: 'Shopper',
        ...(email ? { email } : {}),
        phone: '01000000001',
        address1: '1 Street',
        city: 'Cairo',
        state: 'Cairo',
        postalCode: '11511',
        country: 'EG',
      },
    })
  )) as Answer;
  if (!a.ok) throw new Error(`seed refused ${a.code}`);
  return { stub, orderId: decodeRpc<{ orderId: string }>(a.json).orderId };
}
const move = async (
  stub: ReturnType<typeof guestOrder> extends Promise<infer R> ? R['stub'] : never,
  store: string,
  orderId: string,
  status: string
) => {
  const a = (await stub.moneyOp(store, 'orderStatus', encodeRpc({ orderId, status }))) as Answer;
  if (!a.ok) throw new Error(`status refused ${a.code}`);
};

beforeAll(() => setCfBindings(e as unknown as CfBindings));

describe('guest order on a DO store: customer mail per status', () => {
  for (const locale of ['ar', 'en'] as const) {
    it(`shipped (${locale}): the guest gets exactly one mail, at the address typed at checkout`, async () => {
      const store = `ship-${locale}`;
      const { stub, orderId } = await guestOrder(store, locale);
      await move(stub, store, orderId, 'confirmed');
      await move(stub, store, orderId, 'processing');
      await move(stub, store, orderId, 'shipped');
      sent.mails.length = 0;
      const r = await handleOrderStatusChanged(orderId, store, 'shipped', false, passThrough);
      expect(r.ran).toContain('email-shipped');
      expect(sent.mails.map(m => m.to)).toEqual(['guest@example.com']);
      expect(sent.mails[0]!.subject).toContain(locale === 'ar' ? 'اتشحن' : 'Shipped');
    });
  }

  it('shipped: a guest who left no address is skipped on the record, not dropped silently', async () => {
    const store = 'ship-noaddr';
    const { stub, orderId } = await guestOrder(store, 'ar', 'cod', '');
    await move(stub, store, orderId, 'confirmed');
    await move(stub, store, orderId, 'shipped');
    sent.mails.length = 0;
    const r = await handleOrderStatusChanged(orderId, store, 'shipped', false, passThrough);
    expect(sent.mails).toEqual([]);
    expect(r.noRecipient).toEqual(['email-shipped']);
    expect(r.ran).not.toContain('email-shipped');
  });

  for (const locale of ['ar', 'en'] as const) {
    it(`confirmed (${locale}): a PAID guest order gets the payment notice at the checkout address`, async () => {
      const store = `conf-paid-${locale}`;
      const { stub, orderId } = await guestOrder(store, locale, 'card');
      await runInDurableObject(
        stub,
        (_i, st) => void st.storage.sql.exec(`UPDATE orders SET payment_status = 'paid'`)
      );
      await move(stub, store, orderId, 'confirmed');
      sent.mails.length = 0;
      const r = await handleOrderStatusChanged(orderId, store, 'confirmed', true, passThrough);
      expect(r.ran).toContain('email-payment-success');
      expect(sent.mails.map(m => m.to)).toEqual(['guest@example.com']);
      expect(sent.mails[0]!.html).toContain('Guest Shopper');
    });
  }

  it('confirmed: an UNPAID cash-on-delivery order never gets a "payment received" notice', async () => {
    const store = 'conf-cod';
    const { stub, orderId } = await guestOrder(store, 'ar');
    await move(stub, store, orderId, 'confirmed');
    sent.mails.length = 0;
    const r = await handleOrderStatusChanged(orderId, store, 'confirmed', false, passThrough);
    expect(sent.mails).toEqual([]);
    expect(r.noRecipient).toBeUndefined(); // skipped for being unpaid, not for a missing address
  });

  it('back-to-back transitions: the superseded one sends nothing, the live one is sent once', async () => {
    const store = 'ship-b2b';
    const { stub, orderId } = await guestOrder(store, 'en');
    await move(stub, store, orderId, 'confirmed');
    await move(stub, store, orderId, 'processing');
    await move(stub, store, orderId, 'shipped');
    sent.mails.length = 0;
    const stale = await handleOrderStatusChanged(orderId, store, 'confirmed', false, passThrough);
    expect(stale.skipped).toBe('already-claimed');
    const live = await Promise.all([
      handleOrderStatusChanged(orderId, store, 'shipped', false, passThrough),
      handleOrderStatusChanged(orderId, store, 'shipped', false, passThrough),
    ]);
    expect(live.filter(x => x.ran.includes('email-shipped'))).toHaveLength(1);
    expect(sent.mails.map(m => m.to)).toEqual(['guest@example.com']);
  });
});

// A REAL signed-in customer: an identity row in the store's DO (customer auth moved to the DO, as in production), an order
// linked to it. The status answer carries the customer and the mails go to the customer's own address.
describe('registered customer on a DO store (PAID-MAIL-1)', () => {
  const S = 'reg-customer';
  const setup = async () => {
    await e.PLATFORM_DB.prepare(
      'INSERT OR REPLACE INTO system_settings (id, key, value) VALUES (?1, ?2, \'{"on":true}\')'
    )
      .bind('reg-marker', `customer_auth_cutover.${S}`)
      .run()
      .catch(() => undefined);
    const stub = e.STORE_DO.get(e.STORE_DO.idFromName(S));
    await stub.authOp(
      S,
      'register',
      JSON.stringify({
        id: 'u-real',
        email: 'real@example.com',
        passwordHash: TEST_PASSWORD_HASH,
        firstName: 'Real',
        lastName: 'Customer',
        verification: { tokenHash: 'v'.repeat(64), expiresAt: Date.now() + 1e9, rowId: 'v1' },
      })
    );
  };

  it('unpaid cash on delivery: the status answer carries the customer, Confirmed sends no payment notice, Shipped mails the customer', async () => {
    await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never).catch(
      () => undefined
    );
    await setup();
    const { stub, orderId } = await guestOrder(S, 'ar', 'cod', '', 'u-real');
    const confirmed = (await OrderService.updateStatus(S, orderId, 'confirmed')) as {
      status: string;
      customer: { email: string } | null;
    };
    expect(confirmed.status).toBe('confirmed');
    expect(confirmed.customer?.email).toBe('real@example.com');
    sent.mails.length = 0;
    await handleOrderStatusChanged(orderId, S, 'confirmed', false, passThrough);
    expect(sent.mails).toEqual([]);
    await move(stub, S, orderId, 'shipped');
    await handleOrderStatusChanged(orderId, S, 'shipped', false, passThrough);
    expect(sent.mails.map(m => m.to)).toEqual(['real@example.com']);
  });

  it('paid: Confirmed sends the payment notice to the customer address', async () => {
    const { stub, orderId } = await guestOrder(S, 'en', 'card', '', 'u-real');
    await runInDurableObject(
      stub,
      (_i, st) =>
        void st.storage.sql.exec(`UPDATE orders SET payment_status = 'paid' WHERE id = ?`, orderId)
    );
    await move(stub, S, orderId, 'confirmed');
    sent.mails.length = 0;
    const r = await handleOrderStatusChanged(orderId, S, 'confirmed', true, passThrough);
    expect(r.ran).toContain('email-payment-success');
    expect(sent.mails.map(m => m.to)).toEqual(['real@example.com']);
  });

  // QA 2026-12-14: a signed-in shopper who TYPES another address at checkout means that person: the mail goes to the typed address, not the profile.
  it('a registered customer who typed an address at checkout: the notice goes to the typed address, not the account', async () => {
    const { stub, orderId } = await guestOrder(S, 'en', 'card', 'typed@example.com', 'u-real');
    await runInDurableObject(
      stub,
      (_i, st) =>
        void st.storage.sql.exec(`UPDATE orders SET payment_status = 'paid' WHERE id = ?`, orderId)
    );
    await move(stub, S, orderId, 'confirmed');
    sent.mails.length = 0;
    const r = await handleOrderStatusChanged(orderId, S, 'confirmed', true, passThrough);
    expect(r.ran).toContain('email-payment-success');
    expect(sent.mails.map(m => m.to)).toEqual(['typed@example.com']);
  });

  // Every way to pay, a guest and a registered customer side by side: the same order state gives both the same answer.
  const who = [
    { name: 'guest', customerId: undefined, email: 'guest@example.com', to: 'guest@example.com' },
    { name: 'registered', customerId: 'u-real', email: '', to: 'real@example.com' },
  ] as const;
  const confirmedMails = async (orderId: string) => {
    sent.mails.length = 0;
    await handleOrderStatusChanged(orderId, S, 'confirmed', false, passThrough);
    return sent.mails.map(m => m.to);
  };
  const setPaymentStatus = (
    stub: Awaited<ReturnType<typeof guestOrder>>['stub'],
    id: string,
    v: string
  ) =>
    runInDurableObject(
      stub,
      (_i, st) =>
        void st.storage.sql.exec('UPDATE orders SET payment_status = ? WHERE id = ?', v, id)
    );

  for (const w of who) {
    for (const method of ['cod', 'card'] as const) {
      it(`${w.name}, ${method} not paid, confirmed by hand by the merchant: no payment notice`, async () => {
        const { orderId } = await guestOrder(S, 'ar', method, w.email, w.customerId);
        await OrderService.updateStatus(S, orderId, 'confirmed');
        expect(await confirmedMails(orderId)).toEqual([]);
      });
    }

    it(`${w.name}, card paid: one notice, and a repeated event sends no second one`, async () => {
      const { stub, orderId } = await guestOrder(S, 'ar', 'card', w.email, w.customerId);
      await setPaymentStatus(stub, orderId, 'paid');
      await move(stub, S, orderId, 'confirmed');
      expect(await confirmedMails(orderId)).toEqual([w.to]);
      expect(await confirmedMails(orderId)).toEqual([]);
    });

    it(`${w.name}, card failed: no payment notice`, async () => {
      const { stub, orderId } = await guestOrder(S, 'ar', 'card', w.email, w.customerId);
      await setPaymentStatus(stub, orderId, 'failed');
      await move(stub, S, orderId, 'confirmed');
      expect(await confirmedMails(orderId)).toEqual([]);
    });

    it(`${w.name}, InstaPay waiting for the merchant: not confirmable by hand, a stray event says nothing`, async () => {
      const { stub, orderId } = await guestOrder(S, 'ar', 'instapay', w.email, w.customerId);
      const a = (await stub.moneyOp(
        S,
        'instapayInitiate',
        encodeRpc({ orderId, expiresAt: Date.now() + 3_600_000, providerRef: `ref-${orderId}` })
      )) as Answer;
      expect(a.ok).toBe(true);
      await expect(move(stub, S, orderId, 'confirmed')).rejects.toThrow(
        'INSTAPAY_CONFIRM_REQUIRED'
      );
      expect(await confirmedMails(orderId)).toEqual([]);
    });
  }

  it('wallet: paid in full gets the notice, a part payment with the rest in cash does not', async () => {
    const stub = e.STORE_DO.get(e.STORE_DO.idFromName(S));
    await runInDurableObject(stub, (_i, st) => {
      // the orders of the tests above count towards this shopper's open-order limit
      st.storage.sql.exec("UPDATE orders SET status = 'delivered'");
      st.storage.sql.exec(
        "INSERT OR IGNORE INTO customers (id, store_id, first_name, last_name, user_id) VALUES ('crm-real', ?, 'Real', 'Customer', 'u-real')",
        S
      );
      st.storage.sql.exec(
        "INSERT INTO customer_wallets (id, store_id, customer_id, balance) VALUES ('w-real', ?, 'u-real', 1000000)",
        S
      );
    });
    const part = await guestOrder(S, 'ar', 'cod', '', 'u-real', 400);
    await move(part.stub, S, part.orderId, 'confirmed');
    expect(await confirmedMails(part.orderId)).toEqual([]);
    const full = await guestOrder(S, 'ar', 'wallet', '', 'u-real', 900_000);
    await move(full.stub, S, full.orderId, 'confirmed');
    expect(await confirmedMails(full.orderId)).toEqual(['real@example.com']);
  });
});
