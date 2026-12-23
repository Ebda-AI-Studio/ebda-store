// A return through the routes the admin calls (create, approve, receive, refund-preview, complete, list), the real ReturnService,
// PaymentService, refund job, books job and refund email, on workerd with a real StoreDO. Stubbed: sign-in, the plan gate, the payment
// provider, and what leaves the system (mail queue, WhatsApp / SMS, push, the event queue, whose event is then handed to the two jobs).
// Every case: the previewed amount = the recorded one = what the provider is asked for = receipt = books = the shopper's message.
import { createServer } from 'node:http';
import express from 'express';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { env, applyD1Migrations, runInDurableObject } from 'cloudflare:test';
import { handleAsNodeRequest } from 'cloudflare:node';
import { decodeRpc, doSyncSql, encodeRpc } from '@ebda-src/repo';
import { createPostgresRemovedClient, runWithRequestDb } from '@ebda/database';
import { issueSaleDocument } from '../../../packages/repo/src/do/fiscal';
import unlikeSentSql from '../../../docs/runbooks/returns-recorded-unlike-sent.sql?raw';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';

type Row = Record<string, any>;
const out = vi.hoisted(() => ({
  events: [] as Array<{ name: string; data: any }>,
  mails: [] as Array<{ html: string }>,
  messages: [] as Array<{ event: string; amount: { minor: number; currency: string } }>,
  pushes: [] as number[],
  /** what the provider was asked for; an absent amount = all that is left on the payment */
  asked: [] as Array<{ transactionId: string; amount?: number }>,
  answer: 'ok' as 'ok' | 'refuse' | 'timeout' | 'pending',
  /** runs while the provider call is still open, with the id it is about to answer */
  during: null as ((refundId: string) => Promise<unknown>) | null,
  lastRefundId: '',
}));
const { pass } = vi.hoisted(() => ({
  pass: (_q: unknown, _s: unknown, next: () => void) => next(),
}));

// as wrangler.jsonc does for the Worker
vi.mock('@sentry/node', () => import('../src/cf/stubs/sentry-node'));
vi.mock('@sentry/profiling-node', () => import('../src/cf/stubs/sentry-profiling-node'));

vi.mock('../src/middleware/auth', async orig => ({
  ...(await orig<object>()),
  authenticate: (req: Row, _res: unknown, next: () => void) => {
    req.user = { userId: 'merchant', role: 'store_admin' };
    next();
  },
  rejectImpersonated: pass,
}));
vi.mock('../src/middleware/store-access', async orig => ({
  ...(await orig<object>()),
  requireStoreAccess: pass,
}));
vi.mock('../src/middleware/feature-gate', async orig => ({
  ...(await orig<object>()),
  requireFeature: () => pass,
}));
vi.mock('../src/middleware/security', async orig => ({
  ...(await orig<object>()),
  auditLog: vi.fn(async () => undefined),
  writeLimiter: pass,
}));
vi.mock('../src/services/feature.service', () => ({
  featureService: {
    isFeatureEnabled: vi.fn(async (_s: string, f: string) => f !== 'customer_wallet'),
  },
}));
vi.mock('../src/services/alerts.service', () => ({ sendAlert: vi.fn(async () => ({})) }));
vi.mock('../src/services/email-queue.service', () => ({
  SKIPPED_INVALID_RECIPIENT_ID: 'skipped-invalid-recipient',
  emailQueue: {
    enqueue: vi.fn(async (_s: string | null, m: { html: string }) => {
      out.mails.push(m);
      return 'queued';
    }),
  },
}));
vi.mock('../src/services/notification-dispatcher.service', () => ({
  notificationDispatcher: {
    dispatch: vi.fn(
      async (_s: string, event: string, d: { amount: { minor: number; currency: string } }) => {
        out.messages.push({ event, amount: d.amount });
      }
    ),
  },
}));
vi.mock('../src/services/onesignal.service', () => ({
  OneSignalService: {
    notifyAdminsOfRefund: vi.fn(async (d: { total: number }) => void out.pushes.push(d.total)),
  },
}));
vi.mock('../src/lib/inngest/client', () => ({
  inngest: {
    send: vi.fn(async (e: { name: string; data: unknown }) => void out.events.push(e)),
    createFunction: (_o: unknown, fn: unknown) => ({ fn }),
  },
}));
vi.mock('../src/services/payment-providers/credentials', async orig => ({
  ...(await orig<object>()),
  toProviderCredentials: () => ({ apiKey: 'stub' }),
}));
vi.mock('../src/services/payment-providers/v2-bridge', async orig => {
  const { ProviderRejectedError } =
    await import('../src/services/payment-providers/refund-outcome');
  return {
    ...(await orig<object>()),
    V2ProviderBridge: class {
      async refund(r: { transactionId: string; amount?: number }) {
        out.asked.push({ transactionId: r.transactionId, amount: r.amount });
        if (out.answer === 'refuse') throw new ProviderRejectedError('refused', 400);
        if (out.answer === 'timeout') throw new Error('timeout');
        const refundId = `re-${crypto.randomUUID()}`;
        out.lastRefundId = refundId;
        await out.during?.(refundId);
        return { refundId, status: out.answer === 'pending' ? 'pending' : 'completed' };
      }
    },
  };
});
vi.mock('@ebda/database', async orig => {
  const real = await orig<typeof import('@ebda/database')>();
  const store = { id: 'x', name: 'Shop', nameAr: 'Shop', settings: {}, emailSenderLocalPart: 'o' };
  return {
    ...real,
    withStore: vi.fn(async (_id: string, fn: (tx: unknown) => unknown) =>
      fn({ store: { findUnique: async () => store, findFirst: async () => store } })
    ),
  };
});

import '../src/lib/store-scope-resolver';
import { redis } from '../src/services/redis.service';
import returnRoutes from '../src/routes/return.routes';
import * as repo from '../src/lib/repo-factory';
import { sendAlert } from '../src/services/alerts.service';
import { affiliateService } from '../src/services/affiliate.service';
import { OrderService } from '../src/services/order.service';
import { ReturnService } from '../src/services/return.service';
import { partialRefundBody, type PartialRefundResult } from '../src/lib/partial-refund-response';
import { PaymentService } from '../src/services/payment-providers/payment.factory';
import {
  REFUND_CLAIM_EVENT,
  REFUND_RELEASED_EVENT,
  refundMayHaveExecuted,
} from '../src/services/payment-providers/refund-outcome';
import { emailMoney } from '../src/services/email-templates/_util';
import { handleOrderRefunded } from '../src/lib/inngest/functions/order-refunded';
import { accountingPostRefundJournal } from '../src/lib/inngest/functions/accounting-post-refund-journal';

const e = env as unknown as {
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: DurableObjectNamespace<StoreDO>;
};
const PORT = 4871;
const step = { run: <T>(_id: string, fn: () => Promise<T>): Promise<T> => fn() };
const inRequest = <T>(f: () => Promise<T>) =>
  runWithRequestDb(() => createPostgresRemovedClient(() => undefined), f);

beforeAll(async () => {
  setCfBindings(e as unknown as CfBindings);
  await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never);
  // the customers live in the store's own database, as in production
  await e.PLATFORM_DB.prepare(
    `INSERT OR REPLACE INTO system_settings (id, key, value) VALUES ('auth', 'customer_auth_cutover.__all', '{"on":true}')`
  ).run();
  const app = express();
  app.use(express.json());
  app.use('/stores/:storeId/returns', returnRoutes);
  app.use((err: Row, _req: unknown, res: any, _next: unknown) =>
    res.status(err.statusCode ?? 500).json({ error: { code: err.code, message: err.message } })
  );
  createServer(app).listen(PORT);
});
beforeEach(() => {
  for (const list of [out.events, out.mails, out.messages, out.pushes, out.asked]) list.length = 0;
  out.answer = 'ok';
  out.during = null;
});

/** goods 5000 + 7000; the coupon (2000) is on the first product only */
async function shop(o: {
  provider?: 'cod' | 'paymob';
  coupon?: boolean;
  wallet?: number;
  shipping?: number;
}) {
  const store = crypto.randomUUID();
  const provider = o.provider ?? 'cod';
  const stub = e.STORE_DO.get(e.STORE_DO.idFromName(store));
  const op = async (name: string, args: object): Promise<Row> => {
    const a = (await stub.moneyOp(store, name, encodeRpc(args))) as
      | { ok: true; json: string }
      | { ok: false; code: string };
    if (!a.ok) throw new Error(`${name} refused ${a.code}`);
    return decodeRpc<Row>(a.json);
  };
  const q = (sql: string, ...p: unknown[]) =>
    runInDurableObject(stub, (_i, s) => s.storage.sql.exec(sql, ...p).toArray() as Row[]);
  const ts = Date.now() - 1000;
  await e.PLATFORM_DB.prepare(
    "INSERT INTO stores (id, name, slug, owner_id, storage_backend, status, created_at, updated_at) VALUES (?1, 'Shop', ?1, 'owner', 'do', 'active', ?2, ?2)"
  )
    .bind(store, ts)
    .run();
  await stub.moneyOp(store, 'cancel', encodeRpc({ orderId: 'nope' })); // binds the store
  await q(
    `INSERT OR REPLACE INTO store_config (store_id, accounting_enabled) VALUES (?, 1)`,
    store
  );
  await q(
    `INSERT OR REPLACE INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Shop', 'shop', 'owner')`,
    store
  );
  await q(
    `INSERT INTO customers (id, store_id, first_name, last_name, user_id) VALUES ('crm', ?, 'A', 'B', 'cust')`,
    store
  );
  await q(
    `INSERT INTO payment_configs (id, store_id, provider, is_enabled, is_default) VALUES ('pc', ?, 'paymob', 1, 1)`,
    store
  );
  if (o.shipping)
    await q(
      `INSERT INTO shipping_zones (id, store_id, name, areas, delivery_fee) VALUES ('z', ?, 'All', '[]', ?)`,
      store,
      o.shipping
    );
  const products = [crypto.randomUUID(), crypto.randomUUID()];
  for (const [i, price] of [5000, 7000].entries())
    await q(
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES (?, ?, ?, ?, ?, 50, 'active')`,
      products[i],
      store,
      `p${i}`,
      `p${i}`,
      price
    );
  for (const [code, type] of Object.entries({
    1000: 'asset',
    1020: 'asset',
    1200: 'asset',
    2100: 'liability',
    2150: 'liability',
    2160: 'liability',
    4000: 'revenue',
    4010: 'revenue',
    4090: 'revenue',
    5000: 'expense',
  }))
    await q(
      `INSERT INTO accounts (id, store_id, code, name_en, type, is_system) VALUES (?, ?, ?, ?, ?, 1)`,
      `a${code}`,
      store,
      code,
      code,
      type
    );
  if (o.coupon)
    await q(
      `INSERT INTO coupons (id, store_id, code, name, type, value, scope_product_ids, scope_category_ids) VALUES ('c', ?, 'C', 'C', 'fixed', 2000, ?, '[]')`,
      store,
      JSON.stringify([products[0]])
    );
  if (o.wallet)
    await op('walletEntry', {
      customerId: 'cust',
      amount: o.wallet,
      type: 'admin_adjust',
      idempotencyKey: 'gift',
    });
  const orderId = (
    await op('createOrder', {
      lines: products.map(productId => ({ productId, quantity: 1 })),
      customerId: 'cust',
      couponCode: o.coupon ? 'C' : undefined,
      walletAmount: o.wallet,
      paymentMethod: provider,
      locale: 'en',
      shippingAddress: {
        name: 'A',
        firstName: 'A',
        email: 'shopper@example.com',
        phone: '+201001234567',
        area: 'Cairo',
        city: 'Cairo',
      },
    })
  ).orderId as string;
  const total = (await q('SELECT total FROM orders WHERE id = ?', orderId))[0].total as number;
  const onPayment = total - (o.wallet ?? 0);
  await q(
    `UPDATE orders SET status = 'delivered', payment_status = 'paid', delivered_at = ? WHERE id = ?`,
    ts,
    orderId
  );
  await q('DELETE FROM payments WHERE order_id = ?', orderId);
  await q(
    `INSERT INTO payments (id, order_id, provider, status, amount, transaction_id, paid_at, created_at, updated_at) VALUES ('pay', ?, ?, 'completed', ?, ?, ?, ?, ?)`,
    orderId,
    provider,
    onPayment,
    provider === 'paymob' ? `tx-${store}` : null,
    ts,
    ts,
    ts
  );
  await runInDurableObject(stub, (_i, s) => {
    const db = doSyncSql(s.storage);
    db.transactionSync(() => issueSaleDocument(db, { storeId: store, orderId, now: ts }));
  });
  await op('journalSale', { orderId });
  const items = await q('SELECT id, product_id FROM order_items WHERE order_id = ?', orderId);

  const lineOf = (i: number) => items.find(x => x.product_id === products[i])!.id as string;

  const call = async (method: string, path: string, body?: object) => {
    const json = body ? JSON.stringify(body) : undefined;
    const res = await inRequest(() =>
      handleAsNodeRequest(
        PORT,
        new Request(`http://api.test/stores/${store}/returns${path}`, {
          method,
          headers: json
            ? { 'content-type': 'application/json', 'content-length': String(json.length) }
            : {},
          body: json,
        })
      )
    );
    return { status: res.status, body: (await res.json()) as Row };
  };
  const sum = async (sql: string, ...p: unknown[]) => ((await q(sql, ...p))[0].n as number) ?? 0;
  /** money out so far, read from the receipts, the books and the wallet */
  const facts = async () => {
    const net = (codes: string) =>
      sum(
        `SELECT COALESCE(SUM(l.credit - l.debit), 0) AS n FROM journal_lines l JOIN accounts a ON a.id = l.account_id WHERE a.code IN (${codes})`
      );
    return {
      receipts: await sum(
        `SELECT COALESCE(SUM(total_amount), 0) AS n FROM fiscal_documents WHERE doc_type IN ('credit_note', 'refund_receipt')`
      ),
      booksOutside: (await net(`'1000', '1020'`)) + onPayment,
      booksWallet: (await net(`'2150'`)) + (o.wallet ?? 0),
      wallet: await sum(
        `SELECT COALESCE(SUM(amount), 0) AS n FROM wallet_transactions WHERE order_id = ? AND amount > 0`,
        orderId
      ),
    };
  };
  /** the queued order/refunded events, delivered twice to the refund job and the books job */
  const deliver = async () => {
    const events = out.events.splice(0).filter(x => x.name === 'order/refunded');
    for (const [i, ev] of [...events, ...events].entries())
      await inRequest(async () => {
        const d = ev.data;
        await handleOrderRefunded(
          d.orderId,
          d.storeId,
          d.restoreInventory,
          // the second round is the stuck-refund sweep's: it sends the event again without the notice
          d.notify && i < events.length,
          step,
          d.partial,
          d.reverseWallet
        );
        await (
          accountingPostRefundJournal as unknown as { fn: (c: object) => Promise<unknown> }
        ).fn({ event: ev, step });
      });
    return events.length;
  };
  const open = async (lines: number[]) => {
    const made = await call('POST', '/admin', {
      orderId,
      type: 'return',
      reason: 'wrong size',
      items: lines.map(i => ({
        orderItemId: lineOf(i),
        quantity: 1,
      })),
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const id = made.body.data.return.id as string;
    for (const next of ['approve', 'received']) {
      const r = await call('POST', `/admin/${id}/${next}`, {});
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    }
    return id;
  };
  const preview = async (id: string, method: string) => {
    const r = await call('GET', `/admin/${id}/refund-preview`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const p = r.body.data.preview;
    return method === 'original'
      ? { outside: p.gateway.amount, wallet: p.gateway.walletShare }
      : { outside: p.recordedAmount, wallet: p.walletBack };
  };
  /** can the dialog send to the card, how much, why not, and does it offer "Already refunded, record only" */
  const card = async (id: string) => {
    const g = (await call('GET', `/admin/${id}/refund-preview`)).body.data.preview.gateway;
    return [g.available, g.amount, g.unavailableReason, g.alreadyPaidToCustomer];
  };
  /** the nightly check for refunds above the charge reads this order and finds nothing */
  const noAlarm = async () =>
    expect(await op('refundOverchargeSweep', {}), 'nightly check').toMatchObject({
      scanned: 1,
      found: 0,
      errors: [],
    });
  const complete = (id: string, refundMethod: string, extra: object = {}) =>
    call('POST', `/admin/${id}/complete`, { refundMethod, ...extra });
  /** "record only", after the merchant confirmed they saw the refund at the payment company */
  const record = (id: string) => complete(id, 'manual', { seenAtProvider: true });
  const listed = async (id: string) =>
    (await call('GET', '/admin/list')).body.data.returns.find((r: Row) => r.id === id).refund;

  /** one return from the preview to the message; every place must name `want` */
  const giveBack = async (lines: number[], method: string, want: Row) => {
    const id = await open(lines);
    return finish(id, method, want);
  };
  const finish = async (id: string, method: string, want: Row) => {
    const before = await facts();
    const left = await sum(`SELECT amount - COALESCE(refunded_amount, 0) AS n FROM payments`);
    expect(await preview(id, method), 'preview').toEqual(want);
    out.asked.length = out.mails.length = out.messages.length = out.pushes.length = 0;
    const done = await complete(id, method);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.data.return.refund, 'answer').toEqual(want);
    expect(await listed(id), 'list').toEqual(want);
    expect(
      out.asked.map(a => a.amount ?? left),
      'asked of the provider'
    ).toEqual(method === 'original' && want.outside > 0 ? [want.outside] : []);
    expect(await deliver()).toBeGreaterThan(0);
    const after = await facts();
    const all = want.outside + want.wallet;
    expect(
      {
        receipts: after.receipts - before.receipts,
        booksOutside: after.booksOutside - before.booksOutside,
        booksWallet: after.booksWallet - before.booksWallet,
        wallet: after.wallet - before.wallet,
      },
      'receipt, books, wallet'
    ).toEqual({
      receipts: all,
      booksOutside: want.outside,
      booksWallet: want.wallet,
      wallet: want.wallet,
    });
    expect(out.messages, 'WhatsApp / SMS').toEqual([
      { event: 'refund_processed', amount: { minor: all, currency: 'EGP' } },
    ]);
    expect(out.pushes, 'push').toEqual([all]);
    expect(out.mails).toHaveLength(1);
    const html = out.mails[0].html;
    expect(html).toContain(`A refund of <strong>${emailMoney(all, 'EGP', 'en')}</strong>`);
    if (want.wallet > 0)
      expect(html).toContain(`${emailMoney(want.wallet, 'EGP', 'en')} of it went to your wallet`);
    else expect(html).not.toContain('went to your wallet');
    expect(html.includes('payment provider')).toBe(method === 'original' && want.outside > 0);
    await noAlarm();
  };
  return {
    store,
    orderId,
    total,
    q,
    op,
    call,
    lineOf,
    open,
    preview,
    card,
    complete,
    record,
    finish,
    giveBack,
    facts,
    deliver,
    noAlarm,
  };
}

/** three days pass since the card refunds were sent: the wait before an unanswered one may be recorded */
const threeDaysOn = (s: Awaited<ReturnType<typeof shop>>) =>
  s.q(
    "UPDATE payment_events SET created_at = created_at - ? WHERE event_type = 'refund_initiated'",
    3 * 24 * 60 * 60 * 1000
  );

describe('a return through the admin routes: one amount everywhere', () => {
  it('a coupon order returned for cash: the goods after the coupon', async () => {
    const s = await shop({ coupon: true, shipping: 6000 });
    expect(s.total).toBe(16000);
    await s.giveBack([0, 1], 'cash', { outside: 10000, wallet: 0 });
  });

  it('a coupon order returned line by line for cash: the line with the coupon gives back less', async () => {
    const s = await shop({ coupon: true, shipping: 6000 });
    await s.giveBack([0], 'cash', { outside: 3000, wallet: 0 });
    await s.giveBack([1], 'cash', { outside: 7000, wallet: 0 });
  });

  it('a part-wallet order returned for cash: the wallet first, the rest in cash', async () => {
    const s = await shop({ wallet: 3000, shipping: 6000 });
    await s.giveBack([0, 1], 'cash', { outside: 9000, wallet: 3000 });
  });

  it('a part-wallet card order returned in full to the card: all that was paid, each part where it came from', async () => {
    const s = await shop({ provider: 'paymob', wallet: 3000, shipping: 6000 });
    await s.giveBack([0, 1], 'original', { outside: 15000, wallet: 3000 });
  });

  for (const shipping of [6000, 0])
    it(`a full card return, shipping ${shipping}: everything left on the card`, async () => {
      const s = await shop({ provider: 'paymob', coupon: true, shipping });
      await s.giveBack([0, 1], 'original', { outside: 10000 + shipping, wallet: 0 });
    });

  it('a card order returned line by line to the card: each line, the shipping stays', async () => {
    const s = await shop({ provider: 'paymob', coupon: true, shipping: 6000 });
    await s.giveBack([0], 'original', { outside: 3000, wallet: 0 });
    await s.giveBack([1], 'original', { outside: 7000, wallet: 0 });
  });

  it('a full card return after part of the order was paid back in cash: the provider is asked only for what is left', async () => {
    const s = await shop({ provider: 'paymob', shipping: 6000 });
    await s.op('refundBook', { orderId: s.orderId, amount: 4000, refundKey: 'cash-1' });
    const id = await s.open([0, 1]);
    const said = await s.preview(id, 'original');
    expect(said).toEqual({ outside: 14000, wallet: 0 });
    expect((await s.complete(id, 'original')).status).toBe(200);
    expect(out.asked.map(a => a.amount)).toEqual([14000]);
    await s.noAlarm();
  });

  it('store credit for one line, the card for the other, then the rest from the order page: never more than was paid', async () => {
    const s = await shop({ provider: 'paymob', shipping: 6000 });
    const refund = (amount?: number) =>
      inRequest(() =>
        PaymentService.refund({ transactionId: `tx-${s.store}`, amount }, undefined, s.store)
      );
    expect((await s.complete(await s.open([0]), 'store_credit')).status).toBe(200);
    expect((await s.complete(await s.open([1]), 'original')).status).toBe(200);
    await refund(1000);
    await refund(); // "all that is left": 18000 - 5000 credit - 7000 - 1000, not the 10000 still on the card
    expect(out.asked.map(a => a.amount)).toEqual([7000, 1000, 5000]);
    // refused by the order's money ceiling, not by any error: 5000 of the card payment is still unused, the order has nothing left
    await expect(refund()).rejects.toMatchObject({ code: 'REFUND_EXCEEDS_REMAINING' });
    expect(out.asked).toHaveLength(3);
    await s.noAlarm();
  });

  it('a claim without a valid amount sends nothing, alerts and is released', async () => {
    const s = await shop({ provider: 'paymob' });
    const real = await repo.storeMoney(s.store);
    for (const amount of [0, -5, undefined]) {
      vi.mocked(sendAlert).mockClear();
      const begin = real!.refundBegin.bind(real);
      const spy = vi.spyOn(repo, 'storeMoney').mockResolvedValue({
        ...real!,
        refundBegin: async (a: Parameters<typeof begin>[0]) => ({ ...(await begin(a)), amount }),
      } as never);
      await expect(
        inRequest(() =>
          PaymentService.refund({ transactionId: `tx-${s.store}` }, undefined, s.store)
        )
      ).rejects.toMatchObject({ code: 'REFUND_CLAIM_WITHOUT_AMOUNT' });
      spy.mockRestore();
      expect(sendAlert).toHaveBeenCalledTimes(1);
      expect(out.asked).toEqual([]);
      expect(await s.q('SELECT refunded_amount AS n FROM payments')).toEqual([{ n: 0 }]);
    }
  });

  it('the provider refuses: nothing is recorded or announced, and the same return can be paid in cash', async () => {
    const s = await shop({ provider: 'paymob', coupon: true, shipping: 6000 });
    const id = await s.open([0, 1]);
    const before = await s.facts();
    out.answer = 'refuse';
    const r = await s.complete(id, 'original');
    expect([r.status, r.body.error.code]).toEqual([502, 'PROVIDER_REFUND_FAILED']);
    expect(out.events.filter(x => x.name === 'order/refunded')).toEqual([]);
    expect(await s.facts()).toEqual(before);
    expect((await s.q('SELECT status, refunded_amount AS n FROM payments'))[0]).toEqual({
      status: 'completed',
      n: 0,
    });
    expect(await s.card(id)).toEqual([true, 16000, null, false]);
    await s.finish(id, 'cash', { outside: 10000, wallet: 0 });
    // there was no open card refund for the merchant to settle
    const settled = `SELECT id FROM payment_events WHERE event_type = 'refund_reconciled'`;
    expect(await s.q(settled)).toEqual([]);
  });

  for (const [lines, amount] of [
    [[0], 3000],
    [[0, 1], 16000],
  ] as const)
    it(`the provider refuses ${lines.length} of 2 lines twice, then accepts: paid once, recorded once`, async () => {
      const s = await shop({ provider: 'paymob', coupon: true, shipping: 6000 });
      const id = await s.open([...lines]);
      out.answer = 'refuse';
      for (let i = 0; i < 2; i++) {
        const r = await s.complete(id, 'original');
        expect([r.status, r.body.error.code]).toEqual([502, 'PROVIDER_REFUND_FAILED']);
        expect(await s.card(id)).toEqual([true, amount, null, false]);
      }
      out.answer = 'ok';
      await s.finish(id, 'original', { outside: amount, wallet: 0 });
      expect(await s.q('SELECT refund_amount AS n FROM returns')).toEqual([{ n: amount }]);
      expect(await s.q('SELECT refunded_amount AS n FROM payments')).toEqual([{ n: amount }]);
      expect((await s.complete(id, 'original')).status).toBeGreaterThanOrEqual(400);
      expect(out.asked).toHaveLength(1);
    });

  it('refused, then a try without an answer: the second one stays open and nothing more is sent', async () => {
    const s = await shop({ provider: 'paymob', coupon: true, shipping: 6000 });
    const id = await s.open([0]);
    out.answer = 'refuse';
    expect((await s.complete(id, 'original')).body.error.code).toBe('PROVIDER_REFUND_FAILED');
    out.answer = 'timeout';
    const r = await s.complete(id, 'original');
    expect([r.status, r.body.error.code]).toEqual([502, 'PROVIDER_REFUND_INDETERMINATE']);
    // unanswered: not yet "already paid" (nobody knows), and no card. After 3 days recording it is offered
    expect(await s.card(id)).toEqual([false, null, 'REFUND_ALREADY_ISSUED', false]);
    await threeDaysOn(s);
    expect(await s.card(id)).toEqual([false, null, 'REFUND_ALREADY_ISSUED', true]);
    out.answer = 'ok';
    expect((await s.complete(id, 'original')).status).toBe(409);
    expect(out.asked.map(a => a.amount)).toEqual([3000, 3000]); // the refused one and the open one
    expect(await s.q('SELECT refunded_amount AS n FROM payments')).toEqual([{ n: 3000 }]);
  });

  it('released before anything was sent: the card is offered again and pays once', async () => {
    const s = await shop({ provider: 'paymob', coupon: true, shipping: 6000 });
    const id = await s.open([0]);
    const real = await repo.storeMoney(s.store);
    const begin = real!.refundBegin.bind(real);
    const spy = vi.spyOn(repo, 'storeMoney').mockResolvedValue({
      ...real!,
      refundBegin: async (a: Parameters<typeof begin>[0]) => ({ ...(await begin(a)), amount: 0 }),
    } as never);
    const r = await s.complete(id, 'original');
    spy.mockRestore();
    expect([r.status, r.body.error.code]).toEqual([502, 'PROVIDER_REFUND_FAILED']);
    expect(out.asked).toEqual([]);
    expect(await s.card(id)).toEqual([true, 3000, null, false]);
    await s.finish(id, 'original', { outside: 3000, wallet: 0 });
  });

  it('events already stored: a release that names only its claim closes that claim and no other', async () => {
    const s = await shop({ provider: 'paymob', coupon: true, shipping: 6000 });
    const id = await s.open([0]);
    const refundKey = `return:${id}`;
    const event = (type: string, details: object) =>
      s.q(
        `INSERT INTO payment_events (id, payment_id, store_id, order_id, event_type, provider, details, occurred_at, created_at) VALUES (?, 'pay', ?, ?, ?, 'paymob', ?, 1, 1)`,
        crypto.randomUUID(),
        s.store,
        s.orderId,
        type,
        JSON.stringify(details)
      );
    await event(REFUND_CLAIM_EVENT, { claimId: 'old-1', refundKey, amount: 3000 });
    await event(REFUND_RELEASED_EVENT, { claimId: 'old-1', reason: 'provider_rejected' });
    expect(await s.card(id)).toEqual([true, 3000, null, false]);
    await event(REFUND_CLAIM_EVENT, { claimId: 'old-2', refundKey, amount: 3000 });
    expect(await s.card(id)).toEqual([false, null, 'REFUND_ALREADY_ISSUED', true]);
    expect((await s.complete(id, 'original')).status).toBe(409);
    expect(out.asked).toEqual([]);
    await event(REFUND_RELEASED_EVENT, { claimId: 'old-2', refundKey }); // one that has the key
    await s.finish(id, 'original', { outside: 3000, wallet: 0 });
  });

  it('a coupon order without shipping, line by line to the card: the coupon line can come last', async () => {
    const s = await shop({ provider: 'paymob', coupon: true });
    await s.giveBack([1], 'original', { outside: 7000, wallet: 0 });
    const id = await s.open([0]);
    expect(await s.card(id)).toEqual([true, 3000, null, false]);
    out.asked.length = 0;
    const done = await s.complete(id, 'original');
    expect(done.body.data.return.refund).toEqual({ outside: 3000, wallet: 0 });
    expect(out.asked.map(a => a.amount)).toEqual([3000]);
    await s.deliver();
    expect(await s.facts()).toEqual({
      receipts: 10000,
      booksOutside: 10000,
      booksWallet: 0,
      wallet: 0,
    });
  });

  it('the last card return empties the card: its message names this return, not the whole order', async () => {
    const s = await shop({ provider: 'paymob', coupon: true });
    await s.giveBack([0], 'original', { outside: 3000, wallet: 0 });
    await s.giveBack([1], 'original', { outside: 7000, wallet: 0 });
  });

  it('the same for an order paid in part from the wallet: the card part and the wallet part of this return', async () => {
    const s = await shop({ provider: 'paymob', wallet: 3000 });
    // 3000 of the 12000 paid came from the wallet, so a quarter of each line goes back there
    await s.giveBack([0], 'original', { outside: 3750, wallet: 1250 });
    await s.giveBack([1], 'original', { outside: 5250, wallet: 1750 });
  });

  it('the last card refund while an earlier return is stuck: its message names what this step paid back', async () => {
    const s = await shop({ provider: 'paymob', wallet: 3000 });
    const stuck = await s.open([0]);
    const other = await s.open([1]);
    const real = await repo.storeMoney(s.store);
    const spy = vi.spyOn(repo, 'storeMoney').mockResolvedValue({
      ...real!,
      returnFinish: async () => {
        throw new Error('connection lost');
      },
    } as never);
    expect((await s.complete(stuck, 'original')).status).toBeGreaterThanOrEqual(500);
    spy.mockRestore();
    expect(out.asked.map(a => a.amount)).toEqual([3750]); // sent to the card, the return is not completed
    await s.deliver();
    out.messages.length = out.mails.length = 0;

    const walletBefore = (await s.facts()).wallet;
    // no other return can go on meanwhile; the order page can still send the rest of the card
    const blocked = await s.complete(other, 'original');
    expect([blocked.status, blocked.body.error.code]).toEqual([409, 'RETURN_ORDER_BUSY']);
    await inRequest(() =>
      PaymentService.refund({ transactionId: `tx-${s.store}` }, undefined, s.store)
    );
    await s.deliver();
    const onCard = (await s.q('SELECT refunded_amount AS n FROM payments'))[0].n - 3750;
    const toWallet = (await s.facts()).wallet - walletBefore;
    expect({ onCard, toWallet }).toEqual({ onCard: 5250, toWallet: 3000 });
    expect(out.messages.map(m => m.amount.minor)).toEqual([onCard + toWallet]);
    expect(out.mails[0].html).toContain(
      `${emailMoney(toWallet, 'EGP', 'en')} of it went to your wallet`
    );
  });

  /** the card is sent the money and the return's completion then fails: it stays open until it is recorded */
  const sentButNotCompleted = async (lines = [0, 1], amount = 18000) => {
    const s = await shop({ provider: 'paymob', shipping: 6000 });
    const id = await s.open(lines);
    const real = await repo.storeMoney(s.store);
    const spy = vi.spyOn(repo, 'storeMoney').mockResolvedValue({
      ...real!,
      returnFinish: async () => {
        throw new Error('connection lost');
      },
    } as never);
    expect((await s.complete(id, 'original')).status).toBeGreaterThanOrEqual(500);
    spy.mockRestore();
    expect(out.asked.map(a => a.amount)).toEqual([amount]); // all of it: goods 12000 and the delivery 6000
    await s.deliver();
    return { s, id };
  };
  const recorded = (s: Awaited<ReturnType<typeof shop>>) =>
    s.q('SELECT refund_amount AS n FROM returns');
  // the query of docs/runbooks/returns-recorded-unlike-sent.sql
  const unlikeSent = (s: Awaited<ReturnType<typeof shop>>) =>
    s.q(unlikeSentSql.replace(/^--.*$/gm, ''));

  it('recorded by hand after the card was sent: the return says what was sent, not what is calculated', async () => {
    const { s, id } = await sentButNotCompleted();
    expect((await s.record(id)).status).toBe(200);
    expect(await recorded(s)).toEqual([{ n: 18000 }]);
    expect(await unlikeSent(s)).toEqual([]);
  });

  it('a return recorded before this keeps its figure, and the read-only query lists it', async () => {
    const { s, id } = await sentButNotCompleted();
    expect((await s.record(id)).status).toBe(200);
    // as it was written before
    await s.q("UPDATE returns SET refund_amount = 12000, refund_method = 'manual'");
    expect((await s.record(id)).status).toBeGreaterThanOrEqual(400);
    expect(await recorded(s)).toEqual([{ n: 12000 }]);
    expect(await unlikeSent(s)).toMatchObject([{ recorded: 12000, sent: 18000 }]);
  });

  /** the one record of a card refund: on the return, the payment, the receipt and the books, and no second send */
  const countedOnce = async (s: Awaited<ReturnType<typeof shop>>, amount: number) => {
    await s.deliver();
    expect(await s.q('SELECT status, refund_method AS m, refund_amount AS n FROM returns')).toEqual(
      [{ status: 'completed', m: 'original', n: amount }]
    );
    expect(await s.q('SELECT refunded_amount AS n FROM payments')).toEqual([{ n: amount }]);
    expect(await s.facts()).toMatchObject({ receipts: amount, booksOutside: amount });
    expect(out.asked.map(a => a.amount)).toEqual([amount]);
    // the shopper is told once, whatever was already sent before the return was recorded
    expect(out.messages.map(m => m.amount.minor)).toEqual([amount]);
    expect(out.pushes).toEqual([amount]);
    expect(out.mails).toHaveLength(1);
    await s.noAlarm();
  };
  const reviews = (s: Awaited<ReturnType<typeof shop>>) =>
    s.q(
      "SELECT json_extract(details, '$.reason') AS reason, json_extract(details, '$.short') AS short FROM payment_events WHERE event_type = 'refund_reconcile_review'"
    );
  /** the company's later word about a refund, as its webhook carries it */
  const companySays = (
    s: Awaited<ReturnType<typeof shop>>,
    status: 'completed' | 'failed',
    amount: number
  ) =>
    s.op('paymentWebhook', {
      input: {
        provider: 'paymob',
        eventId: `later-${status}`,
        providerRef: `tx-${s.store}`,
        kind: 'refund',
        refund: { refundId: 're-later', status, amount },
      },
    });

  it('"record only" without the confirmation is refused and changes nothing', async () => {
    const { s, id } = await sentButNotCompleted([0], 5000);
    const r = await s.complete(id, 'manual');
    expect([r.status, r.body.error.code]).toEqual([409, 'REFUND_NOT_CONFIRMED']);
    expect(await s.q('SELECT status FROM returns')).toEqual([{ status: 'received' }]);
  });

  it('a confirmation for a card refund that is no longer waiting records no payout', async () => {
    const { s, id } = await sentButNotCompleted([0], 5000);
    // given back between opening the dialog and the click
    await s.q(
      `INSERT INTO payment_events (id, payment_id, store_id, order_id, event_type, provider, details, occurred_at, created_at)
       SELECT 'gone', payment_id, store_id, order_id, ?, provider, json_object('claimId', json_extract(details, '$.claimId')), 1, 1
         FROM payment_events WHERE event_type = ?`,
      REFUND_RELEASED_EVENT,
      REFUND_CLAIM_EVENT
    );
    const r = await s.record(id);
    expect([r.status, r.body.error.code]).toEqual([409, 'RECORD_ONLY_STALE']);
    expect(await s.q('SELECT status FROM returns')).toEqual([{ status: 'received' }]);
  });

  it('it saves who confirmed the refund', async () => {
    const { s, id } = await sentButNotCompleted([0], 5000);
    expect((await s.record(id)).status).toBe(200);
    expect(
      await s.q(
        "SELECT json_extract(details, '$.reconciledBy') AS who, json_extract(details, '$.seenAtProvider') AS seen, created_at > 0 AS dated FROM payment_events WHERE event_type = 'refund_reconciled'"
      )
    ).toEqual([{ who: 'merchant', seen: 1, dated: 1 }]);
  });

  it('the company says "paid" after it was recorded: nothing is booked twice', async () => {
    const s = await shop({ provider: 'paymob', shipping: 6000 });
    const id = await s.open([0, 1]);
    out.answer = 'timeout';
    expect((await s.complete(id, 'original')).status).toBe(502);
    await threeDaysOn(s);
    const r = await s.record(id);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    await countedOnce(s, 18000);
    await companySays(s, 'completed', 18000);
    await s.deliver();
    expect(await s.facts()).toMatchObject({ receipts: 18000, booksOutside: 18000 });
    expect(await s.q('SELECT refunded_amount AS n FROM payments')).toEqual([{ n: 18000 }]);
    expect(out.messages).toHaveLength(1);
  });

  it('the company says "failed" after it was recorded: a person is told, nothing is undone', async () => {
    const s = await shop({ provider: 'paymob', shipping: 6000 });
    const id = await s.open([0]);
    out.answer = 'timeout';
    expect((await s.complete(id, 'original')).status).toBe(502);
    await threeDaysOn(s);
    expect((await s.record(id)).status).toBe(200);
    expect(await reviews(s)).toEqual([]);
    await companySays(s, 'failed', 5000);
    expect(await reviews(s)).toEqual([{ reason: 'failed_after_recorded_by_hand', short: null }]);
    expect(await s.q('SELECT status FROM returns')).toEqual([{ status: 'completed' }]);
    expect(await s.q('SELECT refunded_amount AS n FROM payments')).toEqual([{ n: 5000 }]);
  });

  it('paid in part from the wallet: recording gives the wallet part back in the same step, once', async () => {
    const s = await shop({ provider: 'paymob', wallet: 3000 });
    const id = await s.open([0]);
    out.answer = 'timeout';
    expect((await s.complete(id, 'original')).status).toBe(502);
    await threeDaysOn(s);
    expect(await dialog(s, id)).toEqual([true, 'undefined', 3750, 1250]);
    const before = await s.facts();
    out.messages.length = 0;
    expect((await s.record(id)).status).toBe(200);
    expect((await s.record(id)).status).toBeGreaterThanOrEqual(400);
    await s.deliver();
    expect(await recorded(s)).toEqual([{ n: 5000 }]);
    const after = await s.facts();
    expect({
      receipts: after.receipts - before.receipts,
      booksOutside: after.booksOutside - before.booksOutside,
      booksWallet: after.booksWallet - before.booksWallet,
      wallet: after.wallet - before.wallet,
    }).toEqual({ receipts: 5000, booksOutside: 3750, booksWallet: 1250, wallet: 1250 });
    expect(out.messages.map(m => m.amount.minor)).toEqual([5000]);
    expect(await reviews(s)).toEqual([]);
  });

  it('a claim given back between the two steps of "record only" records nothing', async () => {
    const { s, id } = await sentButNotCompleted([0], 5000);
    await s.q(
      `INSERT INTO payment_events (id, payment_id, store_id, order_id, event_type, provider, details, occurred_at, created_at)
       SELECT 'gone', payment_id, store_id, order_id, ?, provider, json_object('claimId', json_extract(details, '$.claimId')), 1, 1
         FROM payment_events WHERE event_type = ?`,
      REFUND_RELEASED_EVENT,
      REFUND_CLAIM_EVENT
    );
    await expect(
      s.op('returnFinish', {
        returnId: id,
        refundMethod: 'manual',
        recordingSent: true,
        seenAtProvider: true,
        userId: 'merchant',
      })
    ).rejects.toThrow('CARD_REFUND_RELEASED');
    expect(await s.q('SELECT status FROM returns')).toEqual([{ status: 'received' }]);
  });

  it('a return left open while the rest of the order was refunded: recording it books what was paid, once', async () => {
    const s = await shop({ provider: 'paymob', wallet: 3000 });
    const stuck = await s.open([0]);
    const real = await repo.storeMoney(s.store);
    const spy = vi.spyOn(repo, 'storeMoney').mockResolvedValue({
      ...real!,
      returnFinish: async () => {
        throw new Error('connection lost');
      },
    } as never);
    // the books hold the wallet balance's own gift entry from the start, so what counts is the change
    const before = await s.facts();
    expect(before.booksWallet).toBe(3000);
    expect((await s.complete(stuck, 'original')).status).toBeGreaterThanOrEqual(500);
    spy.mockRestore();
    await s.deliver();
    await inRequest(() =>
      PaymentService.refund({ transactionId: `tx-${s.store}` }, undefined, s.store)
    );
    await s.deliver();
    const r = await s.record(stuck);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    await s.deliver();
    const after = await s.facts();
    expect({
      receipts: after.receipts - before.receipts,
      booksOutside: after.booksOutside - before.booksOutside,
      booksWallet: after.booksWallet - before.booksWallet,
      wallet: after.wallet - before.wallet,
    }).toEqual({ receipts: 12000, booksOutside: 9000, booksWallet: 3000, wallet: 3000 });
    expect(await reviews(s)).toEqual([]);
  });

  it('"record only" after the card was sent the whole order records it once', async () => {
    const { s, id } = await sentButNotCompleted();
    const r = await s.record(id);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    await countedOnce(s, 18000);
  });

  it('"record only" after the card was sent one line records it once', async () => {
    const { s, id } = await sentButNotCompleted([0], 5000);
    const r = await s.record(id);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    await countedOnce(s, 5000);
  });

  it('"record only" after the card company did not answer records it once', async () => {
    const s = await shop({ provider: 'paymob', shipping: 6000 });
    const id = await s.open([0]);
    out.answer = 'timeout';
    expect((await s.complete(id, 'original')).status).toBe(502);
    await threeDaysOn(s);
    const r = await s.record(id);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    await countedOnce(s, 5000);
  });

  /** what the refund dialog is told about recording: [offered, from when, card, wallet] */
  const dialog = async (s: Awaited<ReturnType<typeof shop>>, id: string) => {
    const p = (await s.call('GET', `/admin/${id}/refund-preview`)).body.data.preview;
    return [p.gateway.alreadyPaidToCustomer, typeof p.recordFrom, p.sentToCard, p.recordWallet];
  };

  for (const provider of ['paymob', 'fawry', 'kashier'])
    it(`no answer, ${provider}: ${provider === 'kashier' ? 'recorded at once' : 'recorded only after 3 days'}`, async () => {
      const s = await shop({ provider: 'paymob', shipping: 6000 });
      const id = await s.open([0]);
      out.answer = 'timeout';
      expect((await s.complete(id, 'original')).status).toBe(502);
      await s.q(
        "UPDATE payment_events SET provider = ? WHERE event_type = 'refund_initiated'",
        provider
      );
      if (provider !== 'kashier') {
        expect(await dialog(s, id)).toEqual([false, 'string', undefined, undefined]);
        const early = await s.record(id);
        expect([early.status, early.body.error.code]).toEqual([409, 'REFUND_RECORD_TOO_EARLY']);
        expect(await s.q('SELECT status FROM returns')).toEqual([{ status: 'received' }]);
        await threeDaysOn(s);
      }
      expect(await dialog(s, id)).toEqual([true, 'undefined', 5000, 0]);
      const r = await s.record(id);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    });

  it('while the card refund is unanswered, no other way to pay is accepted until the claim is released', async () => {
    const s = await shop({ provider: 'paymob', shipping: 6000 });
    const id = await s.open([0]);
    out.answer = 'timeout';
    expect((await s.complete(id, 'original')).status).toBe(502);
    const refused = async () => {
      for (const method of ['cash', 'bank_transfer', 'store_credit']) {
        const r = await s.complete(id, method);
        expect([method, r.status, r.body.error.code]).toEqual([
          method,
          409,
          'REFUND_AWAITING_RECORD',
        ]);
      }
    };
    await refused();
    await s.q('UPDATE returns SET refunded_at = NULL');
    await refused();
    expect(await s.q('SELECT status FROM returns')).toEqual([{ status: 'received' }]);
    await s.q(
      `INSERT INTO payment_events (id, payment_id, store_id, order_id, event_type, provider, details, occurred_at, created_at)
       SELECT 'gone', payment_id, store_id, order_id, ?, provider, json_object('claimId', json_extract(details, '$.claimId')), 1, 1
         FROM payment_events WHERE event_type = ?`,
      REFUND_RELEASED_EVENT,
      REFUND_CLAIM_EVENT
    );
    const r = await s.complete(id, 'cash');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  });

  it('two clicks on "record only" record once', async () => {
    const { s, id } = await sentButNotCompleted([0], 5000);
    const both = await Promise.all([s.record(id), s.record(id)]);
    expect(both.map(r => r.status)).toContain(200);
    await countedOnce(s, 5000);
  });

  for (const method of ['cash', 'bank_transfer', 'store_credit', 'original'])
    it(`after the card was sent, completing the return with "${method}" stays refused`, async () => {
      const { s, id } = await sentButNotCompleted([0], 5000);
      expect((await s.complete(id, method)).status).toBeGreaterThanOrEqual(400);
      expect(await s.q('SELECT status FROM returns')).toEqual([{ status: 'received' }]);
      expect(out.asked.map(a => a.amount)).toEqual([5000]);
    });

  it('a card call that is still running is not recorded over', async () => {
    const s = await shop({ provider: 'paymob', shipping: 6000 });
    const id = await s.open([0]);
    await s.q('UPDATE returns SET refunded_at = ?', Date.now());
    await s.q(
      `INSERT INTO payment_events (id, payment_id, store_id, order_id, event_type, provider, details, occurred_at, created_at) VALUES ('live', 'pay', ?, ?, ?, 'paymob', ?, ?, ?)`,
      s.store,
      s.orderId,
      REFUND_CLAIM_EVENT,
      JSON.stringify({ claimId: 'live', refundKey: `return:${id}`, amount: 5000 }),
      Date.now(),
      Date.now()
    );
    const r = await s.record(id);
    expect([r.status, r.body.error.code]).toEqual([409, 'RETURN_ALREADY_COMPLETING']);
  });

  it('the loyalty programme is off now: a return still takes back the points the order earned while it was on', async () => {
    const s = await shop({});
    const turn = (to: 0 | 1) => s.q('UPDATE store_config SET loyalty_enabled = ?', to);
    const points = async () => (await s.q('SELECT points AS n FROM loyalty_points'))[0].n;
    await turn(1);
    await s.op('loyaltyEarn', { customerId: 'cust', orderId: s.orderId, featureEnabled: true });
    expect(await points()).toBe(120);
    await turn(0);
    await s.giveBack([0], 'cash', { outside: 5000, wallet: 0 });
    expect(await points()).toBe(70);
    await s.giveBack([1], 'cash', { outside: 7000, wallet: 0 });
    expect(await points()).toBe(0);
  });

  // REFUND-AFTER-DISCARD-1217: the order keeps its status after a return paid in cash, so "Mark as refunded" was still offered.
  for (const [shape, parts] of [
    ['one return of everything', [[0, 1]]],
    ['two returns, one line each', [[0], [1]]],
  ] as const)
    it(`everything already came back (${shape}): "Mark as refunded" is refused and changes nothing`, async () => {
      const s = await shop({});
      await s.q('UPDATE store_config SET loyalty_enabled = 1');
      await s.op('loyaltyEarn', { customerId: 'cust', orderId: s.orderId, featureEnabled: true });
      const offered = async () =>
        !(await inRequest(() => OrderService.getById(s.store, s.orderId))).nothingLeftToRefund;
      expect(await offered()).toBe(true);
      for (const [i, lines] of parts.entries()) {
        await s.complete(await s.open([...lines]), 'cash');
        await s.deliver();
        expect(await offered()).toBe(i < parts.length - 1);
      }
      const state = async () => ({
        order: await s.q('SELECT status, payment_status FROM orders'),
        payment: await s.q('SELECT status, refunded_amount FROM payments'),
        stock: (await s.q('SELECT inventory AS n FROM products ORDER BY price')).map(r => r.n),
        points: (await s.q('SELECT points AS n FROM loyalty_points')).map(r => r.n),
        entries: (await s.q('SELECT COUNT(*) AS n FROM journal_entries'))[0].n,
        documents: (await s.q('SELECT COUNT(*) AS n FROM fiscal_documents'))[0].n,
      });
      const before = await state();
      out.messages.length = out.mails.length = out.pushes.length = 0;
      const answer = await inRequest(() =>
        OrderService.updateStatus(s.store, s.orderId, 'refunded')
      ).then(
        () => 'accepted',
        (err: Row) => [err.statusCode, err.code, typeof err.details?.messageAr]
      );
      await s.deliver();
      expect({
        answer,
        ...(await state()),
        told: [out.messages.length, out.mails.length, out.pushes.length],
      }).toEqual({ answer: [409, 'ALREADY_REFUNDED', 'string'], ...before, told: [0, 0, 0] });
    });

  describe('the affiliate commission of a returned order', () => {
    /** The order (120 EGP of goods) came from a click on an affiliate's link; 10% commission. */
    async function referred(s: Awaited<ReturnType<typeof shop>>) {
      await s.q(
        `INSERT INTO affiliates (id, store_id, name, email, referral_code, status, commission_rate) VALUES ('af', ?, 'A', 'partner@example.test', 'CODE', 'approved', 1000)`,
        s.store
      );
      await s.q(
        `INSERT INTO affiliate_referrals (id, store_id, affiliate_id, referral_code, session_id, status, created_at, cookie_expires_at)
         SELECT 'ref', store_id, 'af', 'CODE', 'visitor', 'clicked', created_at - 1000, created_at + 1000 FROM orders WHERE id = ?`,
        s.orderId
      );
      return {
        link: () =>
          inRequest(() =>
            affiliateService.retryLink({
              storeId: s.store,
              orderId: s.orderId,
              referralCode: 'CODE',
              sessionKey: 'visitor',
            })
          ),
        earned: async () =>
          (await s.q('SELECT total_earned AS t, pending_balance AS p FROM affiliates'))[0],
      };
    }

    it('everything comes back in cash, in two parts: the first part keeps the commission, the last one takes it back', async () => {
      const s = await shop({});
      const a = await referred(s);
      await a.link();
      expect(await a.earned()).toEqual({ t: 1200, p: 1200 });
      await s.giveBack([0], 'cash', { outside: 5000, wallet: 0 });
      expect(await a.earned()).toEqual({ t: 1200, p: 1200 });
      await s.giveBack([1], 'cash', { outside: 7000, wallet: 0 });
      expect(await a.earned()).toEqual({ t: 0, p: 0 });
    });

    it.each([
      ['in full, in cash', [[0, 1]], 'cash', 0],
      ['in full, in two cash parts', [[0], [1]], 'cash', 0],
      ['in full, to the card', [[0, 1]], 'original', 0],
      ['in part, in cash', [[0]], 'cash', 1200],
    ])(
      'linked only after the order came back %s: the same commission as if it had been linked in time',
      async (_name, parts, method, commission) => {
        const s = await shop(method === 'original' ? { provider: 'paymob' } : {});
        const a = await referred(s);
        for (const lines of parts) {
          const outside = lines.reduce((n, i) => n + [5000, 7000][i], 0);
          await s.giveBack(lines, method, { outside, wallet: 0 });
        }
        expect(await a.link()).toEqual({ linked: true });
        expect(await a.earned()).toEqual({ t: commission, p: commission });
      }
    );
  });

  it('a part-wallet card order returned line by line to the card: each step is split between the card and the wallet', async () => {
    const s = await shop({ provider: 'paymob', wallet: 3000, shipping: 6000 });
    // 3000 of the 18000 paid came from the wallet: 5000 -> 833, then 12000 -> 2000 in all
    await s.giveBack([0], 'original', { outside: 4167, wallet: 833 });
    await s.giveBack([1], 'original', { outside: 5833, wallet: 1167 });
  });

  it('the refund on the order page: the quote, the answer, the provider, the receipt and the message are one amount', async () => {
    const s = await shop({ provider: 'paymob', coupon: true, shipping: 6000 });
    const items = [{ orderItemId: s.lineOf(0), quantity: 1 }];
    const quote = await s.op('analyticsRefundQuote', { orderId: s.orderId, items });
    expect(quote.figures.original).toEqual({ outside: 3000, wallet: 0 });
    const ret = await inRequest(() =>
      ReturnService.adminPartialRefund(
        s.store,
        'merchant',
        { orderId: s.orderId, reason: 'x', refundMethod: 'original', items },
        crypto.randomUUID()
      )
    );
    expect(partialRefundBody(ret as PartialRefundResult, false)).toMatchObject({
      refundAmount: 3000,
      walletAmount: 0,
    });
    expect(out.asked.map(a => a.amount)).toEqual([3000]);
    await s.deliver();
    expect(await s.facts()).toEqual({
      receipts: 3000,
      booksOutside: 3000,
      booksWallet: 0,
      wallet: 0,
    });
    expect(out.messages).toEqual([
      { event: 'refund_processed', amount: { minor: 3000, currency: 'EGP' } },
    ]);
  });

  for (const [lines, amount] of [
    [[0], 3000],
    [[0, 1], 16000],
  ] as const)
    it(`the provider times out on ${lines.length} of 2 lines and confirms later: paid once, the previewed amount`, async () => {
      const s = await shop({ provider: 'paymob', coupon: true, shipping: 6000 });
      const id = await s.open([...lines]);
      expect(await s.preview(id, 'original')).toEqual({ outside: amount, wallet: 0 });
      out.answer = 'timeout';
      const r = await s.complete(id, 'original');
      expect([r.status, r.body.error.code]).toEqual([502, 'PROVIDER_REFUND_INDETERMINATE']);
      // not known yet: nobody is told, nothing is booked, and the amount is held on the payment
      expect(out.events).toEqual([]);
      expect(await s.facts()).toEqual({ receipts: 0, booksOutside: 0, booksWallet: 0, wallet: 0 });
      const held = () => s.q('SELECT refunded_amount AS n FROM payments');
      expect(await held()).toEqual([{ n: amount }]);
      // the open claim is read from the store's own database: the dialog no longer offers the card
      const dialog = async () =>
        (await s.call('GET', `/admin/${id}/refund-preview`)).body.data.preview;
      // unanswered: the dialog says from when it can be recorded, and does not claim the customer was paid
      const waiting = await dialog();
      expect(typeof waiting.recordFrom).toBe('string');
      expect(waiting.gateway).toMatchObject({
        available: false,
        unavailableReason: 'REFUND_ALREADY_ISSUED',
        alreadyPaidToCustomer: false,
      });
      out.answer = 'ok';
      for (let i = 0; i < 2; i++)
        await inRequest(() =>
          PaymentService.applyPolledRefundOnDo(
            s.store,
            { provider: 'paymob', transactionId: `tx-${s.store}` },
            { refundId: `late-${s.store}`, status: 'completed', amount }
          )
        );
      // a second try by the merchant never pays again
      expect((await s.complete(id, 'original')).status).toBe(409);
      expect(out.asked.map(a => a.amount ?? 16000)).toEqual([amount]);
      expect(await held()).toEqual([{ n: amount }]);
      // confirmed: recording is offered at once, without the 3 days
      const confirmed = await dialog();
      expect([confirmed.recordFrom, confirmed.sentToCard]).toEqual([undefined, amount]);
      // The whole payment: the order is refunded by the confirmation itself. One line: the confirmation books nothing for a
      // return's own refund, so nothing is recorded until the merchant completes it as "Already refunded - record only".
      if (lines.length < 2) {
        await s.deliver();
        expect(await s.facts()).toEqual({
          receipts: 0,
          booksOutside: 0,
          booksWallet: 0,
          wallet: 0,
        });
        const recorded = await s.record(id);
        expect(recorded.status, JSON.stringify(recorded.body)).toBe(200);
        expect(out.asked).toHaveLength(1); // recorded, never paid again
      }
      await s.deliver();
      expect(await s.facts()).toEqual({
        receipts: amount,
        booksOutside: amount,
        booksWallet: 0,
        wallet: 0,
      });
      expect(out.messages).toEqual([
        { event: 'refund_processed', amount: { minor: amount, currency: 'EGP' } },
      ]);
    });
});

// REFUND-LIKE-SHOPIFY-1221: the refund sized by amount, through the service. A failure after the money moved, and the same attempt
// again: one refund, one credit note, one books entry, and the delivery fee is never offered twice.
describe('a refund by amount through the service', () => {
  // as the Worker entry does: the card path's attempt key lives on CfRedis (the AuthState DO)
  beforeAll(async () => {
    await redis.connect();
  });
  type Shop = Awaited<ReturnType<typeof shop>>;
  const refund = (s: Shop, data: object, key: string) =>
    inRequest(() =>
      ReturnService.adminPartialRefund(
        s.store,
        'merchant',
        { orderId: s.orderId, reason: 'x', refundMethod: 'cash', items: [], ...data } as never,
        key
      )
    ) as Promise<Row>;
  const count = async (s: Shop, sql: string) => (await s.q(`SELECT COUNT(*) AS n ${sql}`))[0].n;
  const made = async (s: Shop) => ({
    refunds: await count(s, `FROM order_events WHERE to_status = 'partial_refund_recorded'`),
    notes: await count(
      s,
      `FROM fiscal_documents WHERE doc_type IN ('credit_note', 'refund_receipt')`
    ),
    entries: await count(s, 'FROM journal_entries'),
  });
  const feeLeft = async (s: Shop) =>
    (await s.op('analyticsRefundQuote', { orderId: s.orderId })).shippingRefundable;
  const failFiscalOnce = () =>
    vi
      .spyOn(OrderService as unknown as { fiscalOnDo: () => Promise<void> }, 'fiscalOnDo')
      .mockRejectedValueOnce(new Error('fiscal down'));

  for (const [name, data, amount] of [
    ['a goodwill amount', { amount: 4000 }, 4000],
    ['a line with the delivery fee', { line: true, shipping: { mode: 'full' } }, 11000],
    ['a line with its own value typed', { line: true, amount: 5000 }, 5000],
  ] as const)
    it(`${name}: fails after the booking, the same key again, made exactly once`, async () => {
      const s = await shop({ shipping: 6000 });
      const { line, ...asked } = data as { line?: boolean; amount?: number };
      const items = line ? [{ orderItemId: s.lineOf(0), quantity: 1 }] : [];
      const body = { ...asked, items, confirmAmount: amount };
      const before = await made(s);
      const spy = failFiscalOnce();
      const key = crypto.randomUUID();
      const failed = await refund(s, body, key).catch((e: unknown) => e);
      expect(failed).toMatchObject({
        code: 'PROVIDER_REFUND_INDETERMINATE',
        details: { unfinished: 'press_again' }, // the dialog's own sentence, not the provider one
      });
      // the route's replay guard keeps the key for exactly these errors
      expect(refundMayHaveExecuted(failed)).toBe(true);
      expect(await refund(s, body, key)).toMatchObject({ refundAmount: amount, replayed: true });
      expect(await refund(s, body, key)).toMatchObject({ refundAmount: amount, replayed: true });
      spy.mockRestore();
      await s.deliver();
      expect(await made(s)).toEqual({
        refunds: before.refunds + 1,
        notes: before.notes + 1,
        entries: before.entries + 1,
      });
      expect(await s.facts()).toMatchObject({ receipts: amount, booksOutside: amount });
      expect(await feeLeft(s)).toBe('shipping' in data ? 0 : 6000);
    });

  it('after part of the fee, no more fee is offered than can still be refunded', async () => {
    const s = await shop({ shipping: 6000 });
    await refund(
      s,
      { shipping: { mode: 'amount', amount: 1000 }, confirmAmount: 1000 },
      crypto.randomUUID()
    );
    expect(await feeLeft(s)).toBe(5000);
    const open = (await s.op('analyticsRefundQuote', { orderId: s.orderId })).refundable as number;
    await refund(s, { amount: open - 2000, confirmAmount: open - 2000 }, crypto.randomUUID());
    expect(await feeLeft(s)).toBe(2000);
  });

  it('every line plus the delivery fee is the whole order: all of it comes back into stock', async () => {
    const s = await shop({ shipping: 6000 });
    const items = (
      await s.q('SELECT id, quantity FROM order_items WHERE order_id = ?', s.orderId)
    ).map(r => ({ orderItemId: r.id as string, quantity: Number(r.quantity) }));
    const stock = async () => Number((await s.q('SELECT SUM(inventory) AS n FROM products'))[0].n);
    const before = await stock();
    const { outside, wallet } = (await s.op('analyticsRefundQuote', { orderId: s.orderId, items }))
      .feeFigures.returned.outside;
    await refund(
      s,
      { items, shipping: { mode: 'full' }, wholeOrder: true, confirmAmount: outside + wallet },
      crypto.randomUUID()
    );
    expect(await stock()).toBe(before + items.reduce((n, i) => n + i.quantity, 0));
    expect(await feeLeft(s)).toBe(0);

    // said to be everything while a line is missing: nothing is paid
    const t = await shop({ shipping: 6000 });
    await expect(
      refund(
        t,
        {
          items: [{ orderItemId: t.lineOf(0), quantity: 1 }],
          shipping: { mode: 'full' },
          wholeOrder: true,
        },
        crypto.randomUUID()
      )
    ).rejects.toMatchObject({ code: 'INVALID_QUANTITY' });
    expect(await feeLeft(t)).toBe(6000);
  });

  it('the delivery fee on a card refund is recorded: paid once, not offered again', async () => {
    const s = await shop({ provider: 'paymob', shipping: 6000 });
    const body = { refundMethod: 'original_payment', shipping: { mode: 'full' } };
    const key = crypto.randomUUID();
    expect(await refund(s, body, key)).toMatchObject({
      refundAmount: 6000,
      shippingRefunded: 6000,
    });
    expect(await feeLeft(s)).toBe(0);
    await refund(s, body, key).catch(() => undefined);
    await expect(refund(s, body, crypto.randomUUID())).rejects.toMatchObject({
      code: 'NOTHING_REFUNDABLE',
    });
    expect(out.asked.map(a => a.amount)).toEqual([6000]);
    await s.deliver();
    expect(await s.facts()).toMatchObject({ receipts: 6000, booksOutside: 6000 });
  });

  it('the card refuses: the fee is refundable again; no answer: it stays held and nothing more is sent', async () => {
    const s = await shop({ provider: 'paymob', shipping: 6000 });
    const body = { refundMethod: 'original_payment', shipping: { mode: 'full' } };
    out.answer = 'refuse';
    await expect(refund(s, body, crypto.randomUUID())).rejects.toBeDefined();
    expect(await feeLeft(s)).toBe(6000);
    out.answer = 'timeout';
    const key = crypto.randomUUID();
    await expect(refund(s, body, key)).rejects.toMatchObject({
      code: 'PROVIDER_REFUND_INDETERMINATE',
    });
    expect(await feeLeft(s)).toBe(0);
    out.answer = 'ok';
    await expect(refund(s, body, key)).rejects.toBeDefined();
    expect(out.asked).toHaveLength(2);
  });

  it('the card said yes and recording it failed: the same key never pays again, and says so', async () => {
    const s = await shop({ provider: 'paymob', shipping: 6000 });
    const real = await repo.storeMoney(s.store);
    const spy = vi.spyOn(repo, 'storeMoney').mockResolvedValue({
      ...real!,
      refundComplete: async () => {
        throw new Error('store unreachable');
      },
    } as never);
    const body = { refundMethod: 'original_payment', amount: 4000 };
    const key = crypto.randomUUID();
    const failed = await refund(s, body, key).catch((e: unknown) => e);
    spy.mockRestore();
    expect(failed).toMatchObject({ code: 'PROVIDER_REFUND_INDETERMINATE' });
    expect(refundMayHaveExecuted(failed)).toBe(true);
    await expect(refund(s, body, key)).rejects.toBeDefined();
    expect(out.asked.map(a => a.amount)).toEqual([4000]);
    expect(await s.q('SELECT refunded_amount AS n FROM payments')).toEqual([{ n: 4000 }]);
  });

  for (const [name, wallet, amount] of [
    ['the whole card part of a part-wallet order', 3000, 15000],
    ['everything paid on the card', 0, 18000],
  ] as const)
    it(`a card refund of ${name} never reverses the order`, async () => {
      const s = await shop({ provider: 'paymob', wallet, shipping: 6000 });
      const stock = () => s.q('SELECT SUM(inventory) AS n FROM products');
      const before = await stock();
      await refund(s, { refundMethod: 'original_payment', amount }, crypto.randomUUID());
      await s.deliver();
      expect(out.asked.map(a => a.amount)).toEqual([amount]);
      expect((await s.q('SELECT status FROM orders'))[0].status).toBe('delivered');
      expect(await stock()).toEqual(before);
      expect((await s.facts()).wallet).toBe(0);
    });

  // The provider's confirmation settles the refund WE booked: never "the whole order" because the amount empties the card.
  for (const when of [
    'before our answer',
    'after a lost answer',
    'after a pending answer',
  ] as const)
    for (const [wallet, amount] of [
      [3000, 15000],
      [0, 18000],
    ] as const)
      it(`confirmation ${when}, twice, ${wallet ? 'part-wallet' : 'card-only'} order: one refund, no stock or wallet movement`, async () => {
        const s = await shop({ provider: 'paymob', wallet, shipping: 6000 });
        const stock = () => s.q('SELECT SUM(inventory) AS n FROM products');
        const stockBefore = await stock();
        const before = await made(s);
        const confirm = (refundId: string) =>
          inRequest(() =>
            PaymentService.applyPolledRefundOnDo(
              s.store,
              { provider: 'paymob', transactionId: `tx-${s.store}` },
              { refundId, status: 'completed', amount }
            )
          );
        const send = () =>
          refund(s, { refundMethod: 'original_payment', amount }, crypto.randomUUID());
        if (when === 'before our answer') {
          out.during = confirm;
          await send();
          await confirm(out.lastRefundId);
        } else if (when === 'after a lost answer') {
          out.answer = 'timeout';
          await expect(send()).rejects.toMatchObject({ code: 'PROVIDER_REFUND_INDETERMINATE' });
          await confirm(`late-${s.store}`);
          await confirm(`late-${s.store}`);
        } else {
          out.answer = 'pending';
          await send();
          await confirm(out.lastRefundId);
          await confirm(out.lastRefundId);
        }
        await s.deliver();
        expect(out.asked.map(a => a.amount)).toEqual([amount]);
        expect((await s.q('SELECT status FROM orders'))[0].status).toBe('delivered');
        expect(await stock()).toEqual(stockBefore);
        expect(await made(s)).toEqual({
          refunds: before.refunds + 1,
          notes: before.notes + 1,
          entries: before.entries + 1,
        });
        expect(await s.facts()).toMatchObject({
          receipts: amount,
          booksOutside: amount,
          wallet: 0,
        });
        expect(await s.q('SELECT refunded_amount AS n FROM payments')).toEqual([{ n: amount }]);
      });

  it('an unmatched confirmation that would exceed the charge: kept on the payment, nothing booked or reversed', async () => {
    const s = await shop({ provider: 'paymob', shipping: 6000 });
    const before = await made(s);
    out.answer = 'timeout';
    for (const amount of [6000, 4000])
      await expect(
        refund(s, { refundMethod: 'original_payment', amount }, crypto.randomUUID())
      ).rejects.toMatchObject({ code: 'PROVIDER_REFUND_INDETERMINATE' });
    await inRequest(() =>
      PaymentService.applyPolledRefundOnDo(
        s.store,
        { provider: 'paymob', transactionId: `tx-${s.store}` },
        { refundId: `other-${s.store}`, status: 'completed', amount: 10000 }
      )
    );
    await s.deliver();
    expect((await s.q('SELECT status FROM orders'))[0].status).toBe('delivered');
    expect(await made(s)).toEqual(before);
    expect(await s.q('SELECT refunded_amount AS n FROM payments')).toEqual([{ n: 18000 }]);
    // the provider's fact does not disappear: the team is told
    await vi.waitFor(() =>
      expect(vi.mocked(sendAlert)).toHaveBeenCalledWith(
        expect.objectContaining({
          title: expect.stringContaining('refund_on_unreversible_order'),
          body: expect.stringContaining(`other-${s.store}`),
        })
      )
    );
  });

  it('a claim released later (the provider sent nothing) frees the delivery fee it held', async () => {
    const s = await shop({ provider: 'paymob', shipping: 6000 });
    out.answer = 'timeout';
    await expect(
      refund(
        s,
        { refundMethod: 'original_payment', shipping: { mode: 'full' } },
        crypto.randomUUID()
      )
    ).rejects.toMatchObject({ code: 'PROVIDER_REFUND_INDETERMINATE' });
    expect(await feeLeft(s)).toBe(0);
    const [claim] = await s.q(
      `SELECT json_extract(details, '$.claimId') AS id FROM payment_events WHERE event_type = ?`,
      REFUND_CLAIM_EVENT
    );
    await s.op('refundRelease', { claimId: claim.id, reason: 'provider_rejected' });
    expect(await feeLeft(s)).toBe(6000);
  });
});

// A return of SOME lines that uses up what is left on the card is not "the whole order": the provider's confirmation settles the
// refund we booked, whether it arrives before our answer or instead of it.
describe('the confirmation of a line return that empties the card', () => {
  for (const when of ['before our answer', 'instead of our answer'] as const)
    it(`arrives ${when}: the order and the line that stays with the customer are left alone`, async () => {
      const s = await shop({ provider: 'paymob', coupon: true });
      // goods on the card: 3000 + 7000. 7000 was already given back from the order page.
      await inRequest(() =>
        PaymentService.refund({ transactionId: `tx-${s.store}`, amount: 7000 }, undefined, s.store)
      );
      await s.deliver();
      const kept = () => s.q('SELECT inventory AS n FROM products WHERE price = 7000');
      const before = await kept();
      const id = await s.open([0]);
      const confirm = (refundId: string) =>
        inRequest(() =>
          PaymentService.applyPolledRefundOnDo(
            s.store,
            { provider: 'paymob', transactionId: `tx-${s.store}` },
            { refundId, status: 'completed', amount: 3000 }
          )
        );
      if (when === 'before our answer') out.during = confirm;
      else out.answer = 'timeout';
      const done = await s.complete(id, 'original');
      if (when === 'instead of our answer') {
        expect(done.body.error.code).toBe('PROVIDER_REFUND_INDETERMINATE');
        await confirm(`late-${s.store}`);
      } else expect(done.status, JSON.stringify(done.body)).toBe(200);
      await s.deliver();
      expect((await s.q('SELECT status FROM orders'))[0].status).toBe('delivered');
      expect(await kept()).toEqual(before);
      expect(await s.q('SELECT refunded_amount AS n FROM payments')).toEqual([{ n: 10000 }]);
    });

  it('a confirmation we cannot match is recorded and alerted, and nothing is done on the order', async () => {
    const s = await shop({ provider: 'paymob', coupon: true });
    const kept = () => s.q('SELECT inventory AS n FROM products WHERE price = 7000');
    const before = await kept();
    // two refunds of ours with no answer: the figure below is neither of them, so it cannot be told which one it is
    out.answer = 'timeout';
    await expect(
      inRequest(() =>
        PaymentService.refund({ transactionId: `tx-${s.store}`, amount: 7000 }, undefined, s.store)
      )
    ).rejects.toMatchObject({ code: 'PROVIDER_REFUND_INDETERMINATE' });
    const done = await s.complete(await s.open([0]), 'original');
    expect(done.body.error.code).toBe('PROVIDER_REFUND_INDETERMINATE');
    await inRequest(() =>
      PaymentService.applyPolledRefundOnDo(
        s.store,
        { provider: 'paymob', transactionId: `tx-${s.store}` },
        { refundId: `other-${s.store}`, status: 'completed', amount: 10000 }
      )
    );
    await s.deliver();
    expect((await s.q('SELECT status FROM orders'))[0].status).toBe('delivered');
    expect(await kept()).toEqual(before);
    await vi.waitFor(() =>
      expect(vi.mocked(sendAlert)).toHaveBeenCalledWith(
        expect.objectContaining({
          title: expect.stringContaining('refund_on_unreversible_order'),
          body: expect.stringContaining(`other-${s.store}`),
        })
      )
    );
  });
});

// The provider confirms a return's refund but our call never got its answer: the money is back with the shopper, the return is
// still open, and no receipt or books entry exists until a person records it. Somebody has to be told.
describe('a return whose confirmation arrives instead of our answer', () => {
  type Shop = Awaited<ReturnType<typeof shop>>;
  const alerts = (s: Shop) =>
    vi
      .mocked(sendAlert)
      .mock.calls.map(c => c[0])
      .filter(
        a => a.title.includes('return_refund_not_recorded') && a.body.includes(`late-${s.store}`)
      );
  const confirm = (s: Shop) =>
    inRequest(() =>
      PaymentService.applyPolledRefundOnDo(
        s.store,
        { provider: 'paymob', transactionId: `tx-${s.store}` },
        { refundId: `late-${s.store}`, status: 'completed', amount: 3000 }
      )
    );

  /** the late event marks the return open (the sweep reminds on it), and "record only" writes the event that ends that */
  const lateOpen = (s: Shop) =>
    s.q(
      `SELECT id FROM payment_events WHERE event_type = 'refund_completed' AND json_extract(details, '$.returnOpen') = 1`
    );
  const reconciled = (s: Shop) =>
    s.q(`SELECT id FROM payment_events WHERE event_type = 'refund_reconciled'`);
  /** the claim that was left open and the claim the record closed: the sweep matches them by claim */
  const sameClaim = async (s: Shop) => {
    const claims = (type: string, extra: string) =>
      s.q(
        `SELECT json_extract(details, '$.claimId') AS c FROM payment_events WHERE event_type = '${type}' ${extra}`
      );
    expect(await claims('refund_reconciled', '')).toEqual(
      await claims('refund_completed', "AND json_extract(details, '$.returnOpen') = 1")
    );
  };
  /** what the admin dialog needs to offer "record only" and its confirmation: [already paid, what the card was sent] */
  const offered = async (s: Shop, id: string) => {
    const p = (await s.call('GET', `/admin/${id}/refund-preview`)).body.data.preview;
    return [p.gateway.alreadyPaidToCustomer, p.sentToCard];
  };

  for (const when of ['while our call is open', 'after our call failed'] as const)
    it(`arrives ${when}: a person is told, and "record only" books it once`, async () => {
      const s = await shop({ provider: 'paymob', coupon: true });
      const id = await s.open([0]);
      const before = await s.facts();
      if (when === 'while our call is open')
        out.during = async () => {
          await confirm(s);
          throw new Error('timeout');
        };
      else out.answer = 'timeout';
      const done = await s.complete(id, 'original');
      expect(done.body.error.code).toBe('PROVIDER_REFUND_INDETERMINATE');
      if (when === 'after our call failed') await confirm(s);
      await s.deliver();

      await vi.waitFor(() => expect(alerts(s)).toHaveLength(1));
      expect(alerts(s)[0]!.body).toContain('record only');
      expect((await s.facts()).receipts).toBe(before.receipts);

      expect(await lateOpen(s)).toHaveLength(1);
      expect(await offered(s, id)).toEqual([true, 3000]);
      const recorded = await s.record(id);
      expect(recorded.status, JSON.stringify(recorded.body)).toBe(200);
      expect(await reconciled(s)).toHaveLength(1);
      await sameClaim(s);
      await s.deliver();
      const after = await s.facts();
      expect(after.receipts - before.receipts).toBe(3000);
      expect(after.booksOutside - before.booksOutside).toBe(3000);
      expect(await s.q('SELECT refunded_amount AS n FROM payments')).toEqual([{ n: 3000 }]);
    });

  it('for the whole order: the order reads refunded, the return is still open, a person is told', async () => {
    const s = await shop({ provider: 'paymob', coupon: true });
    const id = await s.open([0, 1]);
    const before = await s.facts();
    out.answer = 'timeout';
    await s.complete(id, 'original');
    await inRequest(() =>
      PaymentService.applyPolledRefundOnDo(
        s.store,
        { provider: 'paymob', transactionId: `tx-${s.store}` },
        { refundId: `late-${s.store}`, status: 'completed', amount: 10000 }
      )
    );
    await s.deliver();
    expect((await s.q('SELECT status FROM orders'))[0].status).toBe('refunded');
    await vi.waitFor(() => expect(alerts(s)).toHaveLength(1));
    expect(alerts(s)[0]!.body).toContain('record only');

    expect(await lateOpen(s)).toHaveLength(1);
    expect(await offered(s, id)).toEqual([true, 10000]);
    const recorded = await s.record(id);
    expect(recorded.status, JSON.stringify(recorded.body)).toBe(200);
    expect(await reconciled(s)).toHaveLength(1);
    await sameClaim(s);
    await s.deliver();
    const after = await s.facts();
    // once: by the confirmation or by the record, never both
    expect(after.receipts - before.receipts).toBe(10000);
    expect(after.booksOutside - before.booksOutside).toBe(10000);
  });

  it('for a refund no return owns, on an order already reversed: nothing is booked again', async () => {
    const s = await shop({ provider: 'paymob', coupon: true });
    out.answer = 'timeout';
    await expect(
      inRequest(() =>
        PaymentService.refund({ transactionId: `tx-${s.store}`, amount: 7000 }, undefined, s.store)
      )
    ).rejects.toMatchObject({ code: 'PROVIDER_REFUND_INDETERMINATE' });
    await s.q(`UPDATE orders SET status = 'refunded'`);
    const before = await s.facts();
    await inRequest(() =>
      PaymentService.applyPolledRefundOnDo(
        s.store,
        { provider: 'paymob', transactionId: `tx-${s.store}` },
        { refundId: `late-${s.store}`, status: 'completed', amount: 7000 }
      )
    );
    await s.deliver();
    expect(await s.facts()).toEqual(before);
  });

  it('arrives after the return was recorded by hand: nothing to tell', async () => {
    const s = await shop({ provider: 'paymob', coupon: true });
    const id = await s.open([0]);
    out.answer = 'timeout';
    await s.complete(id, 'original');
    await threeDaysOn(s);
    const recorded = await s.record(id);
    expect(recorded.status, JSON.stringify(recorded.body)).toBe(200);
    await confirm(s);
    await s.deliver();
    await new Promise(r => setTimeout(r, 200));
    expect(alerts(s)).toEqual([]);
  });
});
