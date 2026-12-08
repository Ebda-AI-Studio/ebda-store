/**
 * Who earns a commission, on workerd with the real store Durable Object and platform D1: the click of the shopper who ordered,
 * never an order of the affiliate, and once, also when the link failed at checkout. Stand-ins: the alert, the audit row, the
 * queue, and the customer directory (an account's email and phone).
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyD1Migrations, env, runInDurableObject } from 'cloudflare:test';
import { encodeRpc } from '@ebda-src/repo';

const out = vi.hoisted(() => ({
  alerts: [] as Array<{ title: string }>,
  audits: [] as Array<{ action: string; resourceId?: string }>,
  queued: [] as Array<{ name: string; data: never }>,
  accounts: {} as Record<string, { email: string | null; phone: string | null }>,
}));
vi.mock('../src/services/alerts.service', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  sendAlert: async (a: { title: string }) => (out.alerts.push(a), 'sent'),
}));
vi.mock('../src/middleware/security', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: async (a: { action: string }) => void out.audits.push(a),
}));
vi.mock('../src/lib/customer-directory', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  customerRow: async (_store: string, id: string) => out.accounts[id] ?? null,
}));

import { setCfBindings, type CfBindings } from '../src/cf/bindings';
import type { StoreDO } from '../src/cf/store-do/store-do';
import '../src/services/platform/router';
import '../src/lib/store-scope-resolver';
import { inngest } from '../src/lib/inngest/client';
import { affiliateService } from '../src/services/affiliate.service';

const e = env as unknown as {
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: DurableObjectNamespace<StoreDO>;
};
const AFFILIATE = { email: 'Partner@Example.test', phone: '+442079460958' };
type Ref = { status: string; order_id: string | null; commission_amount: number | null };

async function shop() {
  const id = crypto.randomUUID();
  await e.PLATFORM_DB.prepare(
    "INSERT INTO stores (id, name, slug, owner_id, plan, status, storage_backend) VALUES (?1, ?1, ?1, ?1, 'professional', 'active', 'do')"
  )
    .bind(id)
    .run();
  const stub = e.STORE_DO.get(e.STORE_DO.idFromName(id));
  await stub.moneyOp(id, 'cancel', encodeRpc({ orderId: 'nope' })); // binds the store
  const sql = <T = Record<string, unknown>>(text: string, ...p: unknown[]) =>
    runInDurableObject(stub, (_i, s) => s.storage.sql.exec(text, ...p).toArray() as unknown as T[]);
  await sql(
    `INSERT INTO affiliates (id, store_id, name, email, phone, referral_code, status, commission_rate) VALUES ('af', ?, 'A', ?, ?, 'CODE', 'approved', 1000)`,
    id,
    AFFILIATE.email,
    AFFILIATE.phone
  );
  let n = 0;
  return {
    id,
    sql,
    click: async (session: string) =>
      (await affiliateService.registerClick(id, 'CODE', session)).referral.id as string,
    order: async (o: { contact?: object; customerId?: string; status?: string } = {}) => {
      const orderId = `${id}-o${++n}`;
      await sql(
        `INSERT INTO orders (id, store_id, order_number, customer_id, status, payment_status, subtotal, total, shipping_address, billing_address, created_at)
         VALUES (?, ?, ?, ?, ?, 'paid', 10000, 10000, ?, '{}', ?)`,
        orderId,
        id,
        `N${n}`,
        o.customerId ?? null,
        o.status ?? 'pending',
        JSON.stringify(o.contact ?? { phone: '+201012345678', email: 'buyer@example.test' }),
        Date.now() + 1
      );
      return orderId;
    },
    refs: () => sql<Ref & { id: string }>('SELECT * FROM affiliate_referrals ORDER BY created_at'),
    earned: async () => (await sql<{ n: number }>('SELECT total_earned AS n FROM affiliates'))[0].n,
  };
}

describe('affiliate commission: the right click, never the own order, once', () => {
  beforeAll(async () => {
    setCfBindings(e as unknown as CfBindings);
    await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never);
  });
  beforeEach(() => {
    vi.restoreAllMocks();
    out.alerts.length = out.audits.length = out.queued.length = 0;
    vi.spyOn(inngest, 'send').mockImplementation((async (ev: never) => {
      out.queued.push(ev);
    }) as never);
  });

  it('two shoppers, one code: each order takes the click of its own shopper; a shopper without a click takes none', async () => {
    const s = await shop();
    const first = await s.click('shopper-1');
    const second = await s.click('shopper-2'); // the newest click of the code
    const order1 = await s.order();
    await affiliateService.linkPlacedOrder(s.id, order1, 'CODE', 'shopper-1');
    const stranger = await s.order();
    await affiliateService.linkPlacedOrder(s.id, stranger, 'CODE', 'shopper-3');
    expect((await s.refs()).map(r => [r.id, r.order_id]).sort()).toEqual(
      [
        [first, order1],
        [second, null],
      ].sort()
    );
    // the visitor id opens a cart, so it is not kept in the click
    expect(JSON.stringify(await s.refs())).not.toContain('shopper-1');
    expect(out.alerts).toEqual([]);
  });

  it('own order by email, by phone in another spelling, or by account: not linked; another buyer earns it', async () => {
    out.accounts = {
      own: { email: ' partner@example.TEST ', phone: null },
      other: { email: 'other@example.test', phone: null },
    };
    const s = await shop();
    await s.click('me');
    for (const o of [
      { contact: { email: 'partner@example.test', phone: '+201012345678' } },
      { contact: { phone: '0044 20 7946 0958' } },
      { customerId: 'own' },
    ]) {
      const id = await s.order(o);
      await affiliateService.linkPlacedOrder(s.id, id, 'CODE', 'me');
      await affiliateService.processCommission(s.id, id);
    }
    expect((await s.refs()).map(r => r.status)).toEqual(['clicked']);
    expect(await s.earned()).toBe(0);

    const real = await s.order({ customerId: 'other' });
    await affiliateService.linkPlacedOrder(s.id, real, 'CODE', 'me');
    await affiliateService.processCommission(s.id, real);
    expect(await s.earned()).toBe(1000);
  });

  it('an own order linked before the rule earns nothing; a commission already recorded stays as it is', async () => {
    const s = await shop();
    const link = (id: string, orderId: string, status: string, amount: number | null) =>
      s.sql(
        `INSERT INTO affiliate_referrals (id, store_id, affiliate_id, order_id, referral_code, status, commission_amount, cookie_expires_at) VALUES (?, ?, 'af', ?, 'CODE', ?, ?, 9999999999999)`,
        id,
        s.id,
        orderId,
        status,
        amount
      );
    const own = { contact: { email: AFFILIATE.email } };
    const open = await s.order(own);
    const paid = await s.order(own);
    await link('open', open, 'converted', null);
    await link('paid', paid, 'commission_paid', 700);
    await s.sql('UPDATE affiliates SET total_earned = 700, pending_balance = 700');
    for (const id of [open, paid]) await affiliateService.processCommission(s.id, id);
    expect(await s.earned()).toBe(700);
    expect((await s.refs()).find(r => r.id === 'paid')).toMatchObject({ commission_amount: 700 });
  });

  it('the link fails at checkout: recorded, alerted, queued; the retry links and pays once, however often it runs', async () => {
    const s = await shop();
    await s.click('shopper');
    await s.click('shopper'); // a second click of the same shopper must not be used by a second retry
    const orderId = await s.order({ status: 'delivered' });
    const link = vi
      .spyOn(affiliateService, 'linkOrderToReferral')
      .mockRejectedValueOnce(new Error('store not reachable'));
    await affiliateService.linkPlacedOrder(s.id, orderId, 'CODE', 'shopper'); // does not throw
    await vi.waitFor(() => expect(out.alerts).toHaveLength(1));
    expect(out.audits).toMatchObject([
      { action: 'affiliate.order_link_failed', resourceId: orderId },
    ]);
    expect(out.queued).toHaveLength(1);
    expect((await s.refs()).every(r => r.order_id === null)).toBe(true);

    link.mockRestore();
    const { data } = out.queued[0];
    await Promise.all([affiliateService.retryLink(data), affiliateService.retryLink(data)]);
    await affiliateService.retryLink(data);
    expect((await s.refs()).filter(r => r.order_id === orderId)).toHaveLength(1);
    expect(await s.earned()).toBe(1000);
  });

  it('the retry after the money was given back in full links the order and pays nothing', async () => {
    const s = await shop();
    const orderId = await s.order({ status: 'delivered' });
    await s.sql("UPDATE orders SET payment_status = 'refunded' WHERE id = ?", orderId);
    await s.sql(
      `INSERT INTO affiliate_referrals (id, store_id, affiliate_id, referral_code, session_id, status, created_at, cookie_expires_at)
       VALUES ('c', ?, 'af', 'CODE', 'key', 'clicked', ?, ?)`,
      s.id,
      Date.now() - 1000,
      Date.now() + 60_000
    );
    const data = { storeId: s.id, orderId, referralCode: 'CODE', sessionKey: 'key' };
    expect(await affiliateService.retryLink(data)).toEqual({ linked: true });
    expect(await s.earned()).toBe(0);
  });

  it('the placed order is not found: recorded and alerted once, and the retry fails loudly instead of ending as done', async () => {
    const s = await shop();
    await s.click('shopper');
    await affiliateService.linkPlacedOrder(s.id, 'missing-order', 'CODE', 'shopper');
    await vi.waitFor(() => expect(out.alerts).toHaveLength(1));
    expect(out.audits).toMatchObject([
      { action: 'affiliate.order_link_failed', resourceId: 'missing-order' },
    ]);
    const { data } = out.queued[0];
    for (let i = 0; i < 2; i++)
      await expect(affiliateService.retryLink(data)).rejects.toThrow('not found');
    expect(out.alerts).toHaveLength(1); // the job layer alerts when the retries are spent
  });

  it('a link that hangs holds the checkout for seconds, not for ever, and goes to the retry', async () => {
    const s = await shop();
    vi.spyOn(affiliateService, 'linkOrderToReferral').mockReturnValue(new Promise(() => {}));
    const t0 = Date.now();
    await affiliateService.linkPlacedOrder(s.id, await s.order(), 'CODE', 'shopper');
    expect(Date.now() - t0).toBeLessThan(6000);
    expect(out.queued).toHaveLength(1);
  });
});
