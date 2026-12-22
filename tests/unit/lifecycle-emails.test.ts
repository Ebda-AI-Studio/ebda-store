/**
 * Self-serve lifecycle emails (growth strategy 3.4): skip rules, templates, unsubscribe token,
 * idempotent send pipeline, the Inngest wiring (event-driven, no cron) and the referral UTMs.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const cfg = vi.hoisted(() => ({
  jwtSecret: 'test-jwt-secret',
  encryptionKey: 'test-encryption-key-0123456789abcdef',
  adminUrl: 'https://store.ebda.app',
  apiUrl: 'https://api.ebda.app',
}));
vi.mock('@api/config', () => ({ config: cfg }));

// In-memory store_lifecycle_emails table + the facts the service reads.
const db = vi.hoisted(() => ({
  rows: [] as Array<{
    storeId: string;
    kind: string;
    status: string;
    reason: string | null;
    createdAt?: Date;
  }>,
  store: {
    name: 'Nour',
    slug: 'nour',
    domain: null as string | null,
    status: 'active',
    settings: {} as Record<string, unknown>,
    ownerId: 'owner-1',
  } as unknown,
  // the identity service's answer; the store record has no owner status on a Durable Object store
  account: { email: 'owner@example.com', status: 'active', emailVerified: true } as unknown,
  earlier: [] as Array<{
    shippingAddress: unknown;
    customerId: string | null;
    status?: string;
    paymentStatus?: string;
    payments?: Array<{ provider: string }>;
  }>,
  sub: { status: 'trialing', trialEndsAt: new Date('2026-11-05T00:00:00Z') } as unknown,
  guide: { add_product: false, payment: false, shipping: false, test_order: false } as Record<
    string,
    boolean
  >,
  order: {
    status: 'confirmed',
    shippingAddress: null,
    customer: { email: 'buyer@example.com' },
  } as unknown,
  recovered: 0,
}));
const sendMock = vi.hoisted(() => vi.fn());
const accountMock = vi.hoisted(() => vi.fn());
vi.mock('@api/lib/identity-client', () => ({ getAccountState: accountMock }));
const typedInMock = vi.hoisted(() => vi.fn());
vi.mock('@api/lib/definer', () => ({ auditLogExists: typedInMock }));
const receiptMock = vi.hoisted(() => vi.fn());
vi.mock('@api/services/billing/receipt-hold', () => ({ receiptReview: receiptMock }));
const switchMock = vi.hoisted(() => vi.fn());
vi.mock('@api/services/owner-mails-switch.service', () => ({ getOwnerMailsSwitch: switchMock }));
// what the plan says about taking orders; the rule itself (ordersOpenFor) is the real one
const planMock = vi.hoisted(() => vi.fn());
vi.mock('@api/services/plan-entitlements', async importOriginal => ({
  ...(await importOriginal<object>()),
  getEntitlements: planMock,
}));

vi.mock('@ebda/database', () => ({
  prisma: {},
  runInTenantContext: (_s: string, fn: () => unknown) => fn(),
  withStore: (_s: string, fn: (tx: unknown) => unknown) =>
    fn({
      store: { findUnique: async () => ({ ...(db.store as object), createdAt: new Date() }) },
      storeSubscription: { findUnique: async () => db.sub },
      // the buyer is a platform `User`, attached after the DO/Postgres order read (Ruling CF-JOBS-4)
      user: {
        findMany: async () => {
          const c = (db.order as { customer?: { email: string } | null }).customer;
          return c ? [{ id: 'u1', email: c.email }] : [];
        },
      },
      storeLifecycleEmail: {
        createMany: async ({ data }: { data: Array<(typeof db.rows)[number]> }) => {
          const d = data[0];
          if (db.rows.some(r => r.storeId === d.storeId && r.kind === d.kind)) return { count: 0 };
          db.rows.push({ ...d, createdAt: new Date() });
          return { count: 1 };
        },
        findUnique: async ({
          where,
        }: {
          where: { storeId_kind: { storeId: string; kind: string } };
        }) =>
          db.rows.find(
            r => r.storeId === where.storeId_kind.storeId && r.kind === where.storeId_kind.kind
          ) ?? null,
        updateMany: async ({
          where,
          data,
        }: {
          where: { storeId: string; kind: string; status?: string; reason?: string };
          data: { status: string; reason: string | null };
        }) => {
          let count = 0;
          for (const r of db.rows)
            if (Object.entries(where).every(([k, v]) => (r as Record<string, unknown>)[k] === v)) {
              Object.assign(r, data);
              count++;
            }
          return { count };
        },
        findMany: async () => db.rows,
      },
    }),
}));
vi.mock('@api/lib/repo-factory', () => ({
  storeRepo: async () => ({ backend: 'pg' }),
  storeDb: async () => ({
    order: {
      findUnique: async () => {
        const o = db.order as {
          status: string;
          shippingAddress: unknown;
          customer?: unknown;
          createdAt?: Date;
        };
        return {
          status: o.status,
          shippingAddress: o.shippingAddress,
          customerId: o.customer ? 'u1' : null,
          createdAt: o.createdAt ?? new Date(),
        };
      },
      // `take` is honoured like the database does: the service reads only the first 20 earlier orders
      findMany: async ({ take }: { take?: number } = {}) =>
        db.earlier
          .map(o => ({ status: 'confirmed', paymentStatus: 'unpaid', payments: [], ...o }))
          .slice(0, take),
    },
    abandonedCart: {
      count: async () => {
        if (db.recovered < 0) throw new Error('store read failed');
        return db.recovered;
      },
    },
  }),
}));
vi.mock('@api/services/setup-guide.service', () => ({
  SetupGuideService: {
    get: async () => ({
      items: Object.entries(db.guide).map(([key, done]) => ({ key, done })),
    }),
  },
}));
vi.mock('@api/services/email.service', () => ({
  EmailService: { sendLifecycleEmail: sendMock },
}));
vi.mock('@api/lib/logger', () => ({ default: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

import { clearDemoStoreCache } from '@api/lib/demo-store';
import {
  LIFECYCLE_EMAIL_KINDS,
  LIFECYCLE_DELAY_DAYS,
  REFERRAL_UTM,
  cairoDaysUntil,
  isLifecycleKind,
  referralUrl,
} from '@ebda/shared';
import {
  listLifecycleLog,
  optOut,
  processLifecycleEmail,
  skipReason,
  type LifecycleFacts,
} from '@api/services/lifecycle-emails.service';
import {
  lifecycleContent,
  lifecycleSubject,
  type LifecycleEmailData,
} from '@api/services/email-templates/lifecycle';
import {
  lifecycleUnsubscribeUrl,
  signLifecycleUnsubscribeToken,
  verifyLifecycleUnsubscribeToken,
} from '@api/lib/lifecycle-unsubscribe-token';

const STORE = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

beforeEach(() => {
  db.rows = [];
  db.sub = { status: 'trialing', trialEndsAt: new Date('2026-11-05T00:00:00Z') };
  db.guide = { add_product: false, payment: false, shipping: false, test_order: false };
  db.store = {
    name: 'Nour',
    slug: 'nour',
    domain: null,
    status: 'active',
    settings: {},
    ownerId: 'owner-1',
  };
  db.account = { email: 'owner@example.com', status: 'active', emailVerified: true };
  db.earlier = [];
  accountMock.mockReset();
  accountMock.mockImplementation(async (id: string) => (id === 'owner-1' ? db.account : null));
  db.order = {
    status: 'confirmed',
    shippingAddress: null,
    customer: { email: 'buyer@example.com' },
  };
  db.recovered = 0;
  clearDemoStoreCache();
  receiptMock.mockReset().mockResolvedValue({ waiting: false });
  typedInMock.mockReset().mockResolvedValue(false);
  switchMock.mockReset().mockResolvedValue({ enabled: true });
  planMock.mockReset().mockResolvedValue({ status: 'active' });
  sendMock.mockReset();
  sendMock.mockResolvedValue(undefined);
});

const facts = (o: Partial<LifecycleFacts> = {}): LifecycleFacts => ({
  productAdded: false,
  paymentDone: false,
  shippingDone: false,
  hasOrder: false,
  trialing: true,
  ...o,
});

describe('skip rules read real state', () => {
  it('add_products: only while no product exists', () => {
    expect(skipReason('add_products', facts())).toBeNull();
    expect(skipReason('add_products', facts({ productAdded: true }))).toBe('products_added');
  });
  it('payment_shipping: skipped only when BOTH are done', () => {
    expect(skipReason('payment_shipping', facts({ paymentDone: true }))).toBeNull();
    expect(skipReason('payment_shipping', facts({ shippingDone: true }))).toBeNull();
    expect(skipReason('payment_shipping', facts({ paymentDone: true, shippingDone: true }))).toBe(
      'payment_and_shipping_done'
    );
  });
  it('test_order: only while there is no order', () => {
    expect(skipReason('test_order', facts())).toBeNull();
    expect(skipReason('test_order', facts({ hasOrder: true }))).toBe('order_placed');
  });
  it('share_link always goes; trial_recap needs a trialing store; first_order needs an order', () => {
    expect(skipReason('share_link', facts({ hasOrder: true, productAdded: true }))).toBeNull();
    expect(skipReason('trial_recap', facts({ trialing: false }))).toBe('not_trialing');
    expect(skipReason('trial_recap', facts())).toBeNull();
    expect(skipReason('first_order', facts())).toBe('no_order');
    expect(skipReason('first_order', facts({ hasOrder: true }))).toBeNull();
  });
});

describe('processLifecycleEmail', () => {
  it('sends once and never twice (a second call or an Inngest retry is a duplicate)', async () => {
    expect(await processLifecycleEmail(STORE, 'add_products')).toEqual({ status: 'sent' });
    expect(await processLifecycleEmail(STORE, 'add_products')).toEqual({ status: 'duplicate' });
    expect(sendMock).toHaveBeenCalledTimes(1);
    const [data, lang] = sendMock.mock.calls[0];
    expect(data.to).toBe('owner@example.com');
    expect(data.unsubscribeUrl).toContain('/public/lifecycle-emails/unsubscribe?token=');
    expect(lang).toBe('ar');
  });

  it('records a skip (with the reason) when the step is already done, and sends nothing', async () => {
    db.guide.add_product = true;
    expect(await processLifecycleEmail(STORE, 'add_products')).toEqual({
      status: 'skipped',
      reason: 'products_added',
    });
    expect(sendMock).not.toHaveBeenCalled();
    expect(db.rows).toMatchObject([
      { storeId: STORE, kind: 'add_products', status: 'skipped', reason: 'products_added' },
    ]);
  });

  it('honours the merchant unsubscribe: nothing is sent while an optout row exists', async () => {
    await optOut(STORE);
    expect(await processLifecycleEmail(STORE, 'test_order')).toEqual({
      status: 'skipped',
      reason: 'opted_out',
    });
    expect(sendMock).not.toHaveBeenCalled();
    expect((await listLifecycleLog(STORE)).optedOut).toBe(true);
  });

  it('skips a suspended store and an owner who is not active', async () => {
    (db.store as { status: string }).status = 'suspended';
    expect(await processLifecycleEmail(STORE, 'share_link')).toMatchObject({
      reason: 'store_not_active',
    });
    (db.store as { status: string }).status = 'active';
    db.account = { email: 'owner@example.com', status: 'suspended', emailVerified: true };
    expect(await processLifecycleEmail(STORE, 'test_order')).toMatchObject({
      reason: 'store_not_active',
    });
    db.account = { email: 'owner@example.com', status: 'active', emailVerified: false };
    expect(await processLifecycleEmail(STORE, 'add_products')).toMatchObject({
      reason: 'no_recipient',
    });
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('an identity outage is not a skip: it throws, nothing is recorded, the next try sends', async () => {
    accountMock.mockRejectedValueOnce(new Error('identity down'));
    await expect(processLifecycleEmail(STORE, 'share_link')).rejects.toThrow('identity down');
    expect(db.rows).toEqual([]);
    expect(await processLifecycleEmail(STORE, 'share_link')).toEqual({ status: 'sent' });
  });

  it('a failed read of the recovered carts records nothing, so the next try sends the trial mail', async () => {
    db.recovered = -1;
    await expect(processLifecycleEmail(STORE, 'trial_recap')).rejects.toThrow('store read failed');
    expect(db.rows).toEqual([]);
    db.recovered = 0;
    expect(await processLifecycleEmail(STORE, 'trial_recap')).toEqual({ status: 'sent' });
  });

  it('a mail whose day has passed is not sent, one that is hours late is', async () => {
    const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000);
    expect(await processLifecycleEmail(STORE, 'add_products', { dueAt: hoursAgo(25) })).toEqual({
      status: 'skipped',
      reason: 'moment_passed',
    });
    expect(await processLifecycleEmail(STORE, 'test_order', { dueAt: hoursAgo(5) })).toEqual({
      status: 'sent',
    });
    expect(sendMock).toHaveBeenCalledTimes(1);
  });

  it('an order after another customer order is not called the first; the owner trying the shop does not count', async () => {
    const by = (email: string) => ({ shippingAddress: { email }, customerId: null });
    db.earlier = [by('someone@example.com')];
    expect(await processLifecycleEmail(STORE, 'first_order', { orderId: 'o2' })).toEqual({
      status: 'ignored',
      reason: 'not_first_order',
    });
    expect(db.rows).toEqual([]);
    db.earlier = [by('Owner@example.com')];
    expect(await processLifecycleEmail(STORE, 'first_order', { orderId: 'o2' })).toEqual({
      status: 'sent',
    });
  });

  it('a store without a signup trial (made by a super admin) gets the setup mails and the first-order mail, once, and no trial mail', async () => {
    const order = { orderId: 'o1' };
    for (const sub of [null, { status: 'active', trialEndsAt: null }]) {
      db.sub = sub;
      db.rows = [];
      sendMock.mockClear();
      expect(await processLifecycleEmail(STORE, 'trial_recap')).toEqual({
        status: 'ignored',
        reason: 'no_trial',
      });
      expect(db.rows).toEqual([]);
      for (const kind of ['add_products', 'payment_shipping', 'test_order', 'share_link'] as const)
        expect(await processLifecycleEmail(STORE, kind), kind).toEqual({ status: 'sent' });
      expect(await processLifecycleEmail(STORE, 'first_order', order)).toEqual({ status: 'sent' });
      expect(await processLifecycleEmail(STORE, 'first_order', order)).toEqual({
        status: 'duplicate',
      });
      expect(sendMock).toHaveBeenCalledTimes(5);
    }
    db.rows = [];
    db.account = { email: 'owner@example.com', status: 'active', emailVerified: false };
    expect(await processLifecycleEmail(STORE, 'first_order', order)).toMatchObject({
      reason: 'no_recipient',
    });
    expect(sendMock).toHaveBeenCalledTimes(5);
  });

  it('a store that was never opened gets the trial mail, with words of its own, and no setup mail', async () => {
    const store = db.store as { status: string };
    store.status = 'inactive';
    try {
      expect(await processLifecycleEmail(STORE, 'share_link')).toMatchObject({
        reason: 'store_not_active',
      });
      expect(await processLifecycleEmail(STORE, 'trial_recap')).toEqual({ status: 'sent' });
      const sent = sendMock.mock.calls[0][0];
      expect(sent.closed).toBe(true);
      expect(lifecycleContent(sent, 'ar')).toContain('متجرك لسه مقفول');
      expect(lifecycleContent(sent, 'en')).toContain('Your store is still closed');
      expect(lifecycleContent({ ...sent, closed: false }, 'en')).not.toContain('closed');
      // it asks to finish the setup, so its button opens the page with the setup steps
      expect(lifecycleContent(sent, 'en')).toContain(`/stores/${STORE}" class="button"`);
      db.rows = [];
      await optOut(STORE);
      expect(await processLifecycleEmail(STORE, 'trial_recap')).toMatchObject({
        reason: 'opted_out',
      });
      db.rows = [];
      store.status = 'suspended';
      expect(await processLifecycleEmail(STORE, 'trial_recap')).toMatchObject({
        reason: 'store_not_active',
      });
    } finally {
      store.status = 'active';
    }
  });

  it('marks the row failed (never leaves it looking sent) when the enqueue throws', async () => {
    sendMock.mockRejectedValueOnce(new Error('queue down'));
    expect(await processLifecycleEmail(STORE, 'share_link')).toEqual({
      status: 'failed',
      reason: 'ENQUEUE_FAILED',
    });
    expect(db.rows[0]).toMatchObject({ kind: 'share_link', status: 'failed' });
    const log = await listLifecycleLog(STORE);
    expect(log.entries.find(e => e.kind === 'share_link')?.status).toBe('failed');
  });

  it('a mail that failed to queue is sent by the next try, once (row 3996)', async () => {
    sendMock.mockRejectedValueOnce(new Error('queue down'));
    await processLifecycleEmail(STORE, 'share_link');
    expect(await processLifecycleEmail(STORE, 'share_link')).toEqual({ status: 'sent' });
    expect(db.rows[0]).toMatchObject({ kind: 'share_link', status: 'sent', reason: null });
    expect(await processLifecycleEmail(STORE, 'share_link')).toEqual({ status: 'duplicate' });
    expect(sendMock).toHaveBeenCalledTimes(2);
  });

  it('trial_recap carries the recovered-cart count and skips a store that is no longer trialing', async () => {
    db.recovered = 3;
    await processLifecycleEmail(STORE, 'trial_recap', { now: new Date('2026-11-01T00:00:00Z') });
    expect(sendMock.mock.calls[0][0]).toMatchObject({ recoveredCarts: 3, daysLeft: 4 });
    db.rows = [];
    db.sub = { ...(db.sub as object), billingMethod: 'instapay', cancelAtPeriodEnd: true };
    await processLifecycleEmail(STORE, 'trial_recap', { now: new Date('2026-11-01T00:00:00Z') });
    expect(sendMock.mock.calls[1][0].trialEnd.method).toBe('cancelled');
    db.rows = [];
    db.sub = { status: 'active', trialEndsAt: new Date('2026-11-05T00:00:00Z') };
    expect(await processLifecycleEmail(STORE, 'trial_recap')).toMatchObject({
      reason: 'not_trialing',
    });
  });

  it('first_delivered: the referral ask goes after the first DELIVERED order of a real buyer, once (row 3244)', async () => {
    const deliveredByOwner = {
      status: 'delivered',
      shippingAddress: null,
      customer: { email: 'OWNER@example.com' },
    };
    db.order = deliveredByOwner;
    expect(await processLifecycleEmail(STORE, 'first_delivered', { orderId: 'o1' })).toEqual({
      status: 'ignored',
      reason: 'owner_test_order',
    });
    expect(db.rows).toEqual([]); // the first real delivery still gets the ask
    // an order that is not delivered yet is no reason for the ask
    db.order = { ...deliveredByOwner, status: 'shipped', customer: { email: 'buyer@example.com' } };
    expect(await processLifecycleEmail(STORE, 'first_delivered', { orderId: 'o2' })).toEqual({
      status: 'ignored',
      reason: 'order_not_delivered',
    });
    db.order = { ...deliveredByOwner, customer: { email: 'buyer@example.com' } };
    expect(await processLifecycleEmail(STORE, 'first_delivered', { orderId: 'o2' })).toEqual({
      status: 'sent',
    });
    const sent = sendMock.mock.calls[0][0];
    expect(sent.kind).toBe('first_delivered');
    expect(sent.referralUrl).toContain(`utm_source=${REFERRAL_UTM.email.source}`);
    expect(sent.orderUrl).toBeUndefined();
    expect(await processLifecycleEmail(STORE, 'first_delivered', { orderId: 'o3' })).toEqual({
      status: 'duplicate',
    });
  });

  it('first_delivered: a shop that delivered before (no row for this mail yet) does not get the ask; a brand-new shop does, once (store#1489 review)', async () => {
    db.order = {
      status: 'delivered',
      shippingAddress: null,
      customer: { email: 'buyer@example.com' },
    };
    // two earlier deliveries to real buyers: this is not the first
    db.earlier = [
      { shippingAddress: { email: 'a@example.com' }, customerId: null },
      { shippingAddress: { email: 'b@example.com' }, customerId: null },
    ] as typeof db.earlier;
    expect(await processLifecycleEmail(STORE, 'first_delivered', { orderId: 'o9' })).toEqual({
      status: 'ignored',
      reason: 'not_first_delivered',
    });
    expect(db.rows).toEqual([]);
    expect(sendMock).not.toHaveBeenCalled();
    // an earlier delivery that was the owner's own test order does not count
    db.earlier = [
      { shippingAddress: { email: 'OWNER@example.com' }, customerId: null },
    ] as typeof db.earlier;
    expect(await processLifecycleEmail(STORE, 'first_delivered', { orderId: 'o9' })).toEqual({
      status: 'sent',
    });
    // a brand-new shop
    db.rows = [];
    db.earlier = [];
    sendMock.mockClear();
    expect(await processLifecycleEmail(STORE, 'first_delivered', { orderId: 'o9' })).toEqual({
      status: 'sent',
    });
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(await processLifecycleEmail(STORE, 'first_delivered', { orderId: 'o10' })).toEqual({
      status: 'duplicate',
    });
  });

  it('the table has no CHECK on the kind any more: an unknown kind is refused by the code, nothing is recorded', async () => {
    await expect(processLifecycleEmail(STORE, 'not_a_kind' as never)).rejects.toThrow(
      /unknown lifecycle email kind/
    );
    expect(db.rows).toEqual([]);
  });

  it('first_order: opens the order and carries no referral link (row 3244)', async () => {
    expect(await processLifecycleEmail(STORE, 'first_order', { orderId: 'o9' })).toEqual({
      status: 'sent',
    });
    const sent = sendMock.mock.calls[0][0];
    expect(sent.orderUrl).toMatch(/\/orders\/o9$/);
    expect(sent.referralUrl).toBeUndefined();
  });

  it('first_order: a real buyer is mailed; the owner testing is not', async () => {
    db.order = {
      status: 'confirmed',
      shippingAddress: null,
      customer: { email: 'OWNER@example.com' },
    };
    expect(await processLifecycleEmail(STORE, 'first_order', { orderId: 'o1' })).toEqual({
      status: 'ignored',
      reason: 'owner_test_order',
    });
    expect(db.rows).toEqual([]); // not recorded: the next real order still gets the ask
    db.order = {
      status: 'confirmed',
      shippingAddress: null,
      customer: { email: 'buyer@example.com' },
    };
    expect(await processLifecycleEmail(STORE, 'first_order', { orderId: 'o2' })).toEqual({
      status: 'sent',
    });
    // a later order is a duplicate
    expect(await processLifecycleEmail(STORE, 'first_order', { orderId: 'o3' })).toEqual({
      status: 'duplicate',
    });
  });

  const firstOrder = () => processLifecycleEmail(STORE, 'first_order', { orderId: 'o1' });
  const nothingHappened = () => {
    expect(db.rows).toEqual([]);
    expect(sendMock).not.toHaveBeenCalled();
  };

  it('first_order: an order of the days before is no news when it is paid or delivered now', async () => {
    const order = db.order as { createdAt?: Date };
    order.createdAt = new Date(Date.now() - 25 * 3_600_000);
    expect(await firstOrder()).toEqual({ status: 'ignored', reason: 'too_old' });
    nothingHappened();
    order.createdAt = new Date(Date.now() - 20 * 3_600_000);
    expect(await firstOrder()).toEqual({ status: 'sent' });
  });

  it('first_order: not for an order the shop typed in; a look-up that fails throws and records nothing', async () => {
    typedInMock.mockResolvedValueOnce(true);
    expect(await firstOrder()).toEqual({ status: 'ignored', reason: 'typed_in' });
    expect(typedInMock).toHaveBeenCalledWith('order.admin_created', 'order', 'o1');
    typedInMock.mockRejectedValueOnce(new Error('d1 down'));
    await expect(firstOrder()).rejects.toThrow('d1 down');
    nothingHappened();
    expect(await firstOrder()).toEqual({ status: 'sent' });
  });

  it('first_order: not for a cancelled order', async () => {
    (db.order as { status: string }).status = 'cancelled';
    expect(await firstOrder()).toEqual({ status: 'ignored', reason: 'order_unusable' });
    nothingHappened();
  });

  it('first_order: a cancelled order before it counts, a payment in advance that never came does not', async () => {
    const cancelled = { shippingAddress: null, customerId: null, status: 'cancelled' };
    const card = { ...cancelled, payments: [{ provider: 'paymob' }] };
    for (const o of [
      { ...cancelled, payments: [{ provider: 'cod' }] },
      { ...card, paymentStatus: 'refunded' },
    ]) {
      db.earlier = [o];
      expect(await firstOrder()).toEqual({ status: 'ignored', reason: 'not_first_order' });
    }
    nothingHappened();
    db.earlier = [card, { ...card, paymentStatus: 'failed' }];
    expect(await firstOrder()).toEqual({ status: 'sent' });
  });

  it('first_order: a shop with 20 or more orders before it is past its first one, whoever placed them', async () => {
    // payments in advance that never came: none of them counts one by one, but 20 of them are 20 orders of a running shop
    const gaveUp = {
      shippingAddress: null,
      customerId: null,
      status: 'cancelled',
      paymentStatus: 'unpaid',
      payments: [{ provider: 'paymob' }],
    };
    db.earlier = Array.from({ length: 25 }, () => gaveUp);
    expect(await firstOrder()).toEqual({ status: 'ignored', reason: 'not_first_order' });
    nothingHappened();
    db.earlier = Array.from({ length: 19 }, () => gaveUp);
    expect(await firstOrder()).toEqual({ status: 'sent' });
  });

  it('a demo shop gets none of them', async () => {
    (db.store as { isDemo?: boolean }).isDemo = true;
    for (const kind of LIFECYCLE_EMAIL_KINDS)
      expect(await processLifecycleEmail(STORE, kind, { orderId: 'o1' }), kind).toEqual({
        status: 'ignored',
        reason: 'demo_store',
      });
    nothingHappened();
  });

  it('a shop that cannot take orders is not told to try one or to share its link', async () => {
    const past = new Date(Date.now() - 86_400_000);
    const ended = { status: 'trialing', trialEndsAt: past, billingMethod: null };
    for (const plan of [{ status: 'canceled' }, { ...ended, hasSavedCard: false }, null]) {
      planMock.mockResolvedValue(plan);
      db.rows = [];
      for (const kind of ['test_order', 'share_link'] as const)
        expect(await processLifecycleEmail(STORE, kind), kind).toEqual({
          status: 'skipped',
          reason: 'orders_closed',
        });
    }
    expect(sendMock).not.toHaveBeenCalled();
    db.rows = [];
    planMock.mockResolvedValue({ ...ended, hasSavedCard: true });
    expect(await processLifecycleEmail(STORE, 'share_link')).toEqual({ status: 'sent' });
  });

  it('the platform switch is off: nothing goes out, and what was due is not sent after it is on again', async () => {
    switchMock.mockResolvedValue({ enabled: false });
    // a delivered order, so the first-delivered mail is also due
    db.order = { ...(db.order as object), status: 'delivered' };
    for (const kind of LIFECYCLE_EMAIL_KINDS)
      expect(await processLifecycleEmail(STORE, kind, { orderId: 'o1' }), kind).toEqual({
        status: 'skipped',
        reason: 'series_off',
      });
    switchMock.mockResolvedValue({ enabled: true });
    for (const kind of LIFECYCLE_EMAIL_KINDS)
      expect(await processLifecycleEmail(STORE, kind, { orderId: 'o1' }), kind).toEqual({
        status: 'duplicate',
      });
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('the platform switch cannot be read: not sent, not recorded, sent at the next try', async () => {
    switchMock.mockRejectedValueOnce(new Error('d1 down'));
    expect(await processLifecycleEmail(STORE, 'add_products')).toEqual({ status: 'later' });
    nothingHappened();
    expect(await processLifecycleEmail(STORE, 'add_products')).toEqual({ status: 'sent' });
  });

  it('first_order: the 24 hours count from the order, also after the job waited for the switch', async () => {
    const placed = Date.now();
    (db.order as { createdAt?: Date }).createdAt = new Date(placed);
    switchMock.mockRejectedValue(new Error('d1 down'));
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(placed + 3_600_000);
      expect(await firstOrder()).toEqual({ status: 'later' });
      // the job asks again every 3 hours: at 21 hours the mail is still news, at 27 hours it is not
      switchMock.mockResolvedValue({ enabled: true });
      vi.setSystemTime(placed + 21 * 3_600_000);
      expect(await firstOrder()).toEqual({ status: 'sent' });
      db.rows.length = 0;
      vi.setSystemTime(placed + 27 * 3_600_000);
      expect(await firstOrder()).toEqual({ status: 'ignored', reason: 'too_old' });
      expect(db.rows).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('no trial mail while a receipt waits for our check, also for a cancelled plan; nothing is recorded', async () => {
    receiptMock.mockResolvedValue({ waiting: true });
    for (const cancelAtPeriodEnd of [false, true]) {
      db.sub = { ...(db.sub as object), billingMethod: 'instapay', cancelAtPeriodEnd };
      expect(await processLifecycleEmail(STORE, 'trial_recap')).toEqual({
        status: 'ignored',
        reason: 'receipt_waiting',
      });
    }
    nothingHappened();
    // the other mails say nothing about money
    expect(await processLifecycleEmail(STORE, 'share_link')).toEqual({ status: 'sent' });
  });

  it('the days left are days in Cairo, not in UTC', () => {
    // 22:30 UTC on the 4th is 00:30 on the 5th in Cairo (winter, UTC+2)
    const end = new Date('2026-12-04T22:30:00Z');
    expect(cairoDaysUntil(end, new Date('2026-12-04T10:00:00Z'))).toBe(1);
    expect(cairoDaysUntil(end, new Date('2026-12-04T22:10:00Z'))).toBe(0);
  });

  it('log lists every kind in send order, pending until something happened', async () => {
    await processLifecycleEmail(STORE, 'share_link');
    const log = await listLifecycleLog(STORE);
    expect(log.entries.map(e => e.kind)).toEqual([...LIFECYCLE_EMAIL_KINDS]);
    expect(log.entries.find(e => e.kind === 'share_link')?.status).toBe('sent');
    expect(log.entries.find(e => e.kind === 'add_products')?.status).toBe('pending');
  });
});

describe('templates', () => {
  const links = {
    products: 'https://store.ebda.app/stores/s/products',
    payment: 'https://store.ebda.app/stores/s/payment-settings',
    storefront: 'https://nour.ebda.app',
    billing: 'https://store.ebda.app/stores/s/billing',
  };
  const data = (kind: LifecycleEmailData['kind']): LifecycleEmailData => ({
    kind,
    storeName: 'Nour',
    links,
    unsubscribeUrl: 'https://api.ebda.app/api/v1/public/lifecycle-emails/unsubscribe?token=t',
    recoveredCarts: 2,
    daysLeft: 4,
    referralUrl: referralUrl('email', 'nour'),
  });
  for (const kind of LIFECYCLE_EMAIL_KINDS) {
    for (const lang of ['ar', 'en'] as const) {
      it(`${kind} ${lang}: one CTA, an unsubscribe link, no orange, no provider names`, () => {
        const html = lifecycleContent(data(kind), lang);
        const subject = lifecycleSubject(data(kind), lang);
        expect(subject.length).toBeGreaterThan(5);
        expect((html.match(/class="button"/g) ?? []).length).toBe(1);
        expect(html).toContain('lifecycle-emails/unsubscribe?token=t');
        expect(html + subject).not.toMatch(/#ff6e01|orange|resend|inngest|cloudflare|gemini|neon/i);
        if (lang === 'ar') expect(subject).toMatch(/[؀-ۿ]/);
      });
    }
  }
  it('Arabic copy never gendered-addresses (no feminine imperative "ضيفي" / "اطلبي")', () => {
    for (const kind of LIFECYCLE_EMAIL_KINDS) {
      const t = lifecycleContent(data(kind), 'ar') + lifecycleSubject(data(kind), 'ar');
      expect(t).not.toMatch(/ضيفي|اطلبي|حطي|شوفي|ابعتي/);
    }
  });
  it('escapes the store name', () => {
    const html = lifecycleContent(
      { ...data('add_products'), storeName: '<img src=x onerror=1>' },
      'en'
    );
    expect(html).not.toContain('<img src=x');
  });
  it('the first-delivered CTA is a WhatsApp share that carries the referral link', () => {
    const html = lifecycleContent(data('first_delivered'), 'en');
    expect(html).toContain('https://wa.me/?text=');
    expect(decodeURIComponent(html)).toContain('utm_source=merchant_email');
  });
  it('the first-order button opens the order and never asks for a recommendation (row 3244)', () => {
    const orderUrl = 'https://store.ebda.app/stores/s/orders/o1';
    for (const lang of ['ar', 'en'] as const) {
      const html = lifecycleContent({ ...data('first_order'), orderUrl }, lang);
      expect(html).toContain(`href="${orderUrl}"`);
      expect(html).not.toContain('wa.me');
    }
  });
});

describe('unsubscribe token', () => {
  it('round-trips, carries no address, and is bound to its store', () => {
    const t = signLifecycleUnsubscribeToken(STORE);
    expect(verifyLifecycleUnsubscribeToken(t)).toEqual({ storeId: STORE });
    expect(t).not.toContain('@');
    const sig = t.split('.')[1];
    expect(verifyLifecycleUnsubscribeToken(`${OTHER}.${sig}`)).toBeNull();
    expect(verifyLifecycleUnsubscribeToken(`${STORE}.${sig.slice(0, -1)}A`)).toBeNull();
    expect(verifyLifecycleUnsubscribeToken(undefined)).toBeNull();
    expect(verifyLifecycleUnsubscribeToken('x'.repeat(500))).toBeNull();
  });
  it('a campaign token is not a lifecycle token (domain separation)', () => {
    expect(verifyLifecycleUnsubscribeToken(`${STORE}.${'A'.repeat(43)}`)).toBeNull();
  });
  it('the link points at the public GET-confirm / POST-do endpoint', () => {
    expect(lifecycleUnsubscribeUrl(STORE)).toMatch(
      /^https:\/\/api\.ebda\.app\/api\/v1\/public\/lifecycle-emails\/unsubscribe\?token=/
    );
  });
});

describe('referral attribution', () => {
  it('badge and email links carry distinct utm_source, medium and campaign on the marketing site', () => {
    const b = new URL(referralUrl('badge', 'nour.ebda.app'));
    expect(b.searchParams.get('utm_source')).toBe('ebda_store_badge');
    expect(b.searchParams.get('utm_medium')).toBe('referral');
    expect(b.searchParams.get('utm_content')).toBe('nour.ebda.app');
    expect(new URL(referralUrl('email')).searchParams.get('utm_source')).toBe('merchant_email');
    expect(new URL(referralUrl('badge')).searchParams.has('utm_content')).toBe(false);
  });
  it('the storefront badge and the maintenance page both use it (no bare marketing link left)', () => {
    const web = path.resolve(__dirname, '../../apps/web/src');
    for (const f of ['templates/shared/PoweredByEbda.tsx', 'components/StoreMaintenance.tsx']) {
      const src = readFileSync(path.join(web, f), 'utf8');
      expect(src, f).toContain("referralUrl('badge'");
      expect(src, f).not.toMatch(/href=\{BRAND_MARKETING_URL\}/);
    }
  });
});

describe('Inngest wiring (Ruling INNGEST-BUDGET-1: event-driven, no cron)', () => {
  const src = readFileSync(
    path.resolve(__dirname, '../../apps/api/src/lib/inngest/functions/lifecycle-emails.ts'),
    'utf8'
  );
  it('sleeps between steps and registers no cron', () => {
    expect(src).toContain('step.sleepUntil');
    expect(src).not.toMatch(/cron:/);
    expect(src).toContain("event: 'store/went-live'");
    expect(src).toContain("event: 'order/created'");
  });
  // That opening a shop sends it once: signup-funnel-store-writes-d1-do.test.ts. The dates: lifecycle-series-dates.test.ts.
  it('is registered, and creating a shop does not start the series', () => {
    const idx = readFileSync(
      path.resolve(__dirname, '../../apps/api/src/lib/inngest/functions/index.ts'),
      'utf8'
    );
    expect(idx).toMatch(/lifecycleEmails,\s*\n\s*lifecycleFirstOrder/);
    const prov = readFileSync(
      path.resolve(__dirname, '../../apps/api/src/services/provisioning.service.ts'),
      'utf8'
    );
    expect(prov).not.toMatch(/store\/(went-live|self-serve-provisioned)/);
  });
  it('the delays match the strategy (days 1, 3, 5, 7)', () => {
    expect(LIFECYCLE_DELAY_DAYS).toEqual({
      add_products: 1,
      payment_shipping: 3,
      test_order: 5,
      share_link: 7,
    });
    expect(isLifecycleKind('optout')).toBe(false);
  });
});
