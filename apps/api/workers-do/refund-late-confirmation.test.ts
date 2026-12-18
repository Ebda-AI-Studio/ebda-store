// Card refunds whose provider answer is lost, late, repeated or different, through the real PaymentService, refund job and books job on
// workerd with a real StoreDO. The truth is the stub provider's own list of what it sent (`gw.sent`), never `refunded_amount`.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { env, applyD1Migrations, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, doSyncSql, encodeRpc } from '@ebda-src/repo';
import { createPostgresRemovedClient, runWithRequestDb } from '@ebda/database';
import { issueSaleDocument } from '../../../packages/repo/src/do/fiscal';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';

type Row = Record<string, any>;
type Sent = { tx: string; id: string; amount: number };
const gw = vi.hoisted(() => ({
  sent: [] as Array<{ tx: string; id: string; amount: number }>,
  /** ok | refuse | lost (sent, no answer) | dropped (never sent, no answer) */
  answer: 'ok' as 'ok' | 'refuse' | 'lost' | 'dropped',
  /** runs after the money left and before the caller hears anything */
  before: null as null | ((s: { tx: string; id: string; amount: number }) => Promise<unknown>),
  /** runs while a call is at the provider that will refuse it */
  beforeRefusal: null as null | (() => Promise<unknown>),
  /** how the NEXT call ends, whatever `answer` says by then (another refund may run inside it) */
  then: null as null | 'ok' | 'refuse' | 'lost',
  events: [] as Array<{ name: string; data: any }>,
  n: 0,
}));

vi.mock('@sentry/node', () => import('../src/cf/stubs/sentry-node'));
vi.mock('@sentry/profiling-node', () => import('../src/cf/stubs/sentry-profiling-node'));
vi.mock('../src/services/feature.service', () => ({
  featureService: {
    isFeatureEnabled: vi.fn(async (_s: string, f: string) => f !== 'customer_wallet'),
  },
}));
vi.mock('../src/services/alerts.service', () => ({ sendAlert: vi.fn(async () => ({})) }));
vi.mock('../src/services/email-queue.service', () => ({
  SKIPPED_INVALID_RECIPIENT_ID: 'skipped-invalid-recipient',
  emailQueue: { enqueue: vi.fn(async () => 'queued') },
}));
vi.mock('../src/services/notification-dispatcher.service', () => ({
  notificationDispatcher: { dispatch: vi.fn(async () => undefined) },
}));
vi.mock('../src/services/onesignal.service', () => ({
  OneSignalService: { notifyAdminsOfRefund: vi.fn(async () => undefined) },
}));
vi.mock('../src/lib/inngest/client', () => ({
  inngest: {
    send: vi.fn(async (e: { name: string; data: unknown }) => void gw.events.push(e)),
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
      async refund(r: { transactionId: string; amount: number }) {
        const then = gw.then;
        gw.then = null;
        if (gw.beforeRefusal) {
          const run = gw.beforeRefusal;
          gw.beforeRefusal = null;
          await run();
        }
        if ((then ?? gw.answer) === 'refuse') throw new ProviderRejectedError('refused', 400);
        if (gw.answer === 'dropped') throw new Error('timeout');
        const s = { tx: r.transactionId, id: `re-${++gw.n}`, amount: r.amount };
        gw.sent.push(s);
        if (gw.before) await gw.before(s);
        if ((then ?? gw.answer) === 'lost') throw new Error('timeout');
        return { refundId: s.id, status: 'completed' };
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
      fn({
        store: { findUnique: async () => store, findFirst: async () => store },
        user: { findFirst: async () => null },
      })
    ),
  };
});

import '../src/lib/store-scope-resolver';
import { sendAlert } from '../src/services/alerts.service';
import { PaymentService } from '../src/services/payment-providers/payment.factory';
import { handleOrderRefunded } from '../src/lib/inngest/functions/order-refunded';
import { accountingPostRefundJournal } from '../src/lib/inngest/functions/accounting-post-refund-journal';

const e = env as unknown as {
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: DurableObjectNamespace<StoreDO>;
};
const step = { run: <T>(_id: string, fn: () => Promise<T>): Promise<T> => fn() };
const inRequest = <T>(f: () => Promise<T>) =>
  runWithRequestDb(() => createPostgresRemovedClient(() => undefined), f);
const HOURS = 3600_000;

beforeAll(async () => {
  setCfBindings(e as unknown as CfBindings);
  await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never);
});
beforeEach(() => {
  gw.sent.length = 0;
  gw.events.length = 0;
  gw.answer = 'ok';
  gw.before = null;
  vi.mocked(sendAlert).mockClear();
});

/** A delivered, paid order of one product, paid by one card payment per entry of `payments`, its sale receipt and sale entry. */
async function shop(payments: number[], provider = 'paymob') {
  const total = payments.reduce((a, b) => a + b, 0);
  const store = crypto.randomUUID();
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
    `INSERT INTO payment_configs (id, store_id, provider, is_enabled, is_default) VALUES ('pc', ?, 'paymob', 1, 1)`,
    store
  );
  await q(
    `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES ('p', ?, 'p', 'p', ?, 50, 'active')`,
    store,
    total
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
  const orderId = (
    await op('createOrder', {
      lines: [{ productId: 'p', quantity: 1 }],
      paymentMethod: 'paymob',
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
  expect((await q('SELECT total FROM orders WHERE id = ?', orderId))[0].total).toBe(total);
  await q(
    `UPDATE orders SET status = 'delivered', payment_status = 'paid', delivered_at = ? WHERE id = ?`,
    ts,
    orderId
  );
  await q('DELETE FROM payments WHERE order_id = ?', orderId);
  const tx = (i: number) => `tx${i}-${store}`;
  for (const [i, amount] of payments.entries())
    await q(
      `INSERT INTO payments (id, order_id, provider, status, amount, transaction_id, paid_at, created_at, updated_at) VALUES (?, ?, ?, 'completed', ?, ?, ?, ?, ?)`,
      `pay${i}`,
      orderId,
      provider,
      amount,
      tx(i),
      ts,
      ts + i,
      ts
    );
  await runInDurableObject(stub, (_i, s) => {
    const db = doSyncSql(s.storage);
    db.transactionSync(() => issueSaleDocument(db, { storeId: store, orderId, now: ts }));
  });
  await op('journalSale', { orderId });

  const sum = async (sql: string, ...p: unknown[]) => ((await q(sql, ...p))[0].n as number) ?? 0;
  return {
    store,
    orderId,
    q,
    op,
    tx,
    refund: (amount?: number, i = 0) =>
      inRequest(() => PaymentService.refund({ transactionId: tx(i), amount }, undefined, store)),
    /** the provider reports a refund as done, through the section and the follow-up a delivered webhook uses */
    confirm: (s: { tx: string; id: string; amount: number | null }) =>
      inRequest(() =>
        PaymentService.applyPolledRefundOnDo(
          store,
          { provider, transactionId: s.tx },
          { refundId: s.id, status: 'completed', amount: s.amount }
        )
      ),
    /** everything recorded so far happened `ms` ago */
    age: (ms: number) =>
      q(
        'UPDATE payment_events SET created_at = created_at - ?1, occurred_at = occurred_at - ?1',
        ms
      ),
    /** a known customer, so that store credit has a wallet to go to */
    withCustomer: async () => {
      await q(
        `INSERT INTO customers (id, store_id, first_name, last_name) VALUES ('cust', ?, 'A', 'B')`,
        store
      );
      await q(`UPDATE orders SET customer_id = 'cust' WHERE id = ?`, orderId);
    },
    counted: () => sum('SELECT SUM(refunded_amount) AS n FROM payments'),
    order: async () =>
      (await q('SELECT status, payment_status FROM orders WHERE id = ?', orderId))[0],
    stock: () => sum(`SELECT inventory AS n FROM products WHERE id = 'p'`),
    /** the queued order/refunded events, delivered twice to the refund job and the books job */
    deliver: async () => {
      const events = gw.events.splice(0).filter(x => x.name === 'order/refunded');
      for (const ev of [...events, ...events])
        await inRequest(async () => {
          const d = ev.data;
          await handleOrderRefunded(
            d.orderId,
            d.storeId,
            d.restoreInventory,
            false,
            step,
            d.partial,
            d.reverseWallet
          );
          await (
            accountingPostRefundJournal as unknown as { fn: (c: object) => Promise<unknown> }
          ).fn({ event: ev, step });
        });
    },
    /** what a refund leaves behind: the amounts on the order's timeline, on the refund documents and out of the cash accounts */
    effects: async () => ({
      timeline: await sum(
        `SELECT COALESCE(SUM(json_extract(metadata, '$.amount')), 0) AS n FROM order_events WHERE to_status = 'partial_refund_recorded'`
      ),
      documents: await sum(
        `SELECT COALESCE(SUM(total_amount), 0) AS n FROM fiscal_documents WHERE doc_type IN ('credit_note', 'refund_receipt')`
      ),
      books:
        total +
        (await sum(
          `SELECT COALESCE(SUM(l.credit - l.debit), 0) AS n FROM journal_lines l JOIN accounts a ON a.id = l.account_id WHERE a.code IN ('1000', '1020')`
        )),
    }),
  };
}
const really = (tx?: string) =>
  gw.sent.filter((s: Sent) => !tx || s.tx === tx).reduce((a, s) => a + s.amount, 0);
const all = (n: number) => ({ timeline: n, documents: n, books: n });

describe('a refund without an answer is matched with its late confirmation', () => {
  for (const first of [0, 3000])
    for (const outcome of ['timed out', 'no outcome recorded'])
      for (const wait of outcome === 'timed out' ? [0, 5 * HOURS] : [5 * HOURS])
        it(`${first} refunded before, then 7000 ${outcome}, confirmed ${wait / HOURS} h later, three times`, async () => {
          const s = await shop([20200]);
          if (first) await s.refund(first);
          gw.answer = 'lost';
          await expect(s.refund(7000)).rejects.toMatchObject({
            code: 'PROVIDER_REFUND_INDETERMINATE',
          });
          if (outcome !== 'timed out')
            await s.q(`DELETE FROM payment_events WHERE event_type = 'refund_indeterminate'`);
          await s.age(wait);
          const late = gw.sent.at(-1)!;
          await s.confirm(late);
          await s.confirm(late);
          await s.q('DELETE FROM payment_event_log'); // the same refund under a new delivery id
          await s.confirm(late);
          await s.deliver();
          expect(await s.counted()).toBe(really());
          expect(await s.effects()).toEqual(all(really()));
          expect(await s.order()).toEqual({ status: 'delivered', payment_status: 'paid' });
          expect(sendAlert).not.toHaveBeenCalled();
        });

  for (const answer of ['ok', 'lost'] as const)
    it(`the confirmation comes before the answer (${answer})`, async () => {
      const s = await shop([20200]);
      await s.refund(3000);
      gw.answer = answer;
      gw.before = late => s.confirm(late);
      await s.refund(7000).catch(() => undefined);
      gw.before = null;
      await s.q('DELETE FROM payment_event_log');
      await s.confirm(gw.sent.at(-1)!);
      await s.deliver();
      expect(await s.counted()).toBe(10000);
      expect(await s.effects()).toEqual(all(10000));
    });

  for (const real of [6500, 7500])
    it(`the confirmation names ${real} instead of 7000: the provider's figure counts, with an alert`, async () => {
      const s = await shop([20200]);
      await s.refund(3000);
      gw.answer = 'lost';
      await s.refund(7000).catch(() => undefined);
      await s.age(5 * HOURS);
      gw.sent.at(-1)!.amount = real;
      await s.confirm(gw.sent.at(-1)!);
      await s.q('DELETE FROM payment_event_log');
      await s.confirm(gw.sent.at(-1)!);
      await s.deliver();
      expect(await s.counted()).toBe(really());
      expect(await s.effects()).toEqual(all(really()));
      expect(sendAlert).toHaveBeenCalledTimes(1);
    });

  it('a full refund without an answer reverses the order once', async () => {
    const s = await shop([20200]);
    const before = await s.stock();
    gw.answer = 'lost';
    await s.refund().catch(() => undefined);
    await s.age(5 * HOURS);
    await s.confirm(gw.sent[0]);
    await s.q('DELETE FROM payment_event_log');
    await s.confirm(gw.sent[0]);
    await s.deliver();
    expect(await s.counted()).toBe(20200);
    expect(await s.order()).toEqual({ status: 'refunded', payment_status: 'refunded' });
    expect(await s.stock()).toBe(before + 1);
    expect(await s.effects()).toEqual({ timeline: 0, documents: 20200, books: 20200 });
  });
});

describe('refunds the provider names next to ours', () => {
  it('a dashboard refund is added to two refunds of ours without an answer, not held against them', async () => {
    const s = await shop([20200]);
    gw.answer = 'lost';
    await s.refund(500).catch(() => undefined);
    await s.refund(500).catch(() => undefined);
    const dash = { tx: s.tx(0), id: 'dash-1', amount: 1700 };
    gw.sent.push(dash);
    await s.confirm(dash);
    expect(await s.counted()).toBe(2700);
    await s.confirm(gw.sent[0]);
    await s.confirm(gw.sent[1]);
    expect(await s.counted()).toBe(really());
  });

  for (const first of ['lost', 'ok', 'refuse'] as const)
    it(`two refunds of the same amount at once, the second confirmed and answered first (first: ${first})`, async () => {
      const s = await shop([20200]);
      gw.answer = 'ok';
      const second = async () => {
        gw.before = s.confirm;
        await s.refund(1700);
        gw.before = null;
      };
      if (first === 'refuse') gw.beforeRefusal = second;
      else gw.before = second;
      // the first call is at the provider while the second one starts and ends; only then does the first hear something
      gw.then = first;
      await s.refund(1700).catch(() => undefined);
      for (const x of [...gw.sent]) {
        await s.q('DELETE FROM payment_event_log');
        await s.confirm(x);
      }
      await s.deliver();
      expect(really()).toBe(first === 'refuse' ? 1700 : 3400);
      expect(await s.counted()).toBe(really());
      expect(await s.effects()).toEqual(all(really()));
    });
});

/** orders in the random run; raise it by hand for a longer one */
const ORDERS = 60;
describe('random refunds against the provider list', () => {
  const draws = (seed: number) => (n: number) => {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
    return Math.floor((seed / 0x80000000) * n);
  };
  const run = async (gap: boolean) => {
    const rnd = draws(20261208);
    const extra = draws(7); // draws of its own for cash and credit
    const seen = {
      refunds: 0,
      lost: 0,
      dropped: 0,
      dashboard: 0,
      confirmations: 0,
      cash: 0,
      credit: 0,
    };
    const wrong: string[] = [];
    for (let k = 0; k < ORDERS; k++) {
      gw.sent.length = gw.events.length = 0;
      const paid = rnd(2) ? [20200] : [5340, 10000];
      // a third of the orders each: our refunds only; also some that never left; also refunds made in the dashboard
      const kind = k % 3;
      const s = await shop(paid);
      const total = paid.reduce((a, b) => a + b, 0);
      let given = 0;
      if (gap) await s.withCustomer();
      /** the merchant hands back cash or store credit: a fixed amount, or all the admin says is left */
      const giveOutside = async (n: number) => {
        const way = extra(2) ? 'amount' : 'walletCredit';
        const quote = await s.op('analyticsRefundQuote', { orderId: s.orderId });
        const value = extra(3) === 0 ? quote.refundable : [500, 1700][extra(2)];
        if (value <= 0 || (await s.order()).status === 'refunded') return;
        const ok = await s
          .op('refundBook', { orderId: s.orderId, refundKey: `out-${n}`, [way]: value })
          .then(
            () => true,
            () => false
          );
        if (ok !== value <= quote.refundable)
          wrong.push(`${k} step ${n}: ${way} ${value} of ${quote.refundable}: ${ok}`);
        if (!ok) return;
        seen[way === 'amount' ? 'cash' : 'credit']++;
        given += value;
        if (really() + given > total)
          wrong.push(`${k} step ${n}: ${really() + given - total} above the charge by ${way}`);
      };
      const left = (i: number) => paid[i] - really(s.tx(i));
      const owed: Sent[] = []; // sent, and not yet reported to us
      const done: Sent[] = [];
      const tell = async (x: Sent) => {
        seen.confirmations++;
        if (rnd(2)) await s.age(rnd(48) * HOURS);
        if (rnd(3) === 0) await s.q('DELETE FROM payment_event_log');
        await s.confirm(x);
      };
      const check = async (at: string, end = false) => {
        for (const i of paid.keys()) {
          const counted = (
            await s.q('SELECT refunded_amount AS n FROM payments WHERE id = ?', `pay${i}`)
          )[0].n as number;
          const known = gw.sent
            .filter(x => x.tx === s.tx(i) && !owed.includes(x))
            .reduce((a, x) => a + x.amount, 0);
          if (counted < known || counted > paid[i])
            wrong.push(`${k} ${at}: counted ${counted}, known ${known}`);
          if (end && kind !== 1 && counted !== really(s.tx(i)))
            wrong.push(`${k} ${at}: counted ${counted}, sent ${really(s.tx(i))}`);
        }
      };
      for (let n = 0; n < 7; n++) {
        const i = rnd(paid.length);
        const what = rnd(kind === 2 ? 4 : 3);
        const amount = [500, 700, 1000, 1700][rnd(4)];
        if (what === 0 && owed.length) {
          const x = owed.splice(rnd(owed.length), 1)[0];
          await tell(x);
          done.push(x);
        } else if (what === 1 && done.length) await tell(done[rnd(done.length)]);
        else if (what === 3) {
          if (amount > left(i)) continue;
          seen.dashboard++;
          const x = { tx: s.tx(i), id: `dash-${k}-${n}`, amount };
          gw.sent.push(x);
          await tell(x);
          done.push(x);
        } else {
          const answers = ['ok', 'refuse', 'lost', 'lost', kind === 1 ? 'dropped' : 'ok'] as const;
          gw.answer = answers[rnd(5)];
          const early = rnd(4) === 0;
          gw.before = early ? tell : null;
          const had = gw.sent.length;
          const ok = await s.refund(rnd(4) === 0 ? undefined : amount, i).then(
            () => true,
            () => false
          );
          gw.before = null;
          const x = gw.sent[had];
          if (x) {
            seen.refunds++;
            if (really() + given > total)
              wrong.push(`${k} step ${n}: ${really() + given - total} above the charge by card`);
            if (left(i) < 0)
              wrong.push(
                `${k} step ${n}: ${-left(i)} sent above the charge, another amount matched: ${vi.mocked(sendAlert).mock.calls.some(c => JSON.stringify(c).includes(s.store) && JSON.stringify(c).includes('another_amount'))}`
              );
            if (ok || early) done.push(x);
            else {
              seen.lost++;
              owed.push(x);
            }
          } else if (gw.answer === 'dropped') seen.dropped++;
        }
        if (gap && extra(2)) await giveOutside(n);
        await check(`step ${n}`);
      }
      while (owed.length) {
        const x = owed.splice(rnd(owed.length), 1)[0];
        await s.age(6 * HOURS);
        await s.confirm(x);
      }
      await s.deliver();
      await check('end', true);
      // a dashboard refund has no document or entry yet, and one that never left has none to have
      if (kind === 0 && !gap) {
        const f = await s.effects();
        if (f.documents !== really() || f.books !== really())
          wrong.push(`${k} end: sent ${really()}, documents ${f.documents}, books ${f.books}`);
        const back = really() === paid.reduce((a, b) => a + b, 0);
        if (((await s.order()).status === 'refunded') !== back)
          wrong.push(`${k} end: order ${(await s.order()).status}, sent ${really()}`);
      }
    }
    console.log(
      'random run',
      JSON.stringify(seen),
      'wrong',
      wrong.length,
      wrong.slice(0, 40).join(' | ')
    );
    expect(wrong).toEqual([]);
    expect(Math.min(seen.lost, seen.dropped, seen.dashboard)).toBeGreaterThan(5);
    if (gap) expect(Math.min(seen.cash, seen.credit)).toBeGreaterThan(5);
  };
  it(
    `${ORDERS} orders: what is counted is what was sent, and nothing goes out above the charge`,
    () => run(false),
    900_000
  );
  it(
    `${ORDERS} orders: the same with cash and store credit given in between`,
    () => run(true),
    900_000
  );
});

describe('a refund matched by its amount only is held back until there is proof', () => {
  /** 500 sent without an answer, and a dashboard refund of 500 that takes its place */
  const gap = async (payments = [20200]) => {
    const s = await shop(payments);
    gw.answer = 'lost';
    await s.refund(500).catch(() => undefined);
    const dash = { tx: s.tx(0), id: 'dash-1', amount: 500 };
    gw.sent.push(dash);
    await s.confirm(dash);
    gw.answer = 'ok';
    return s;
  };
  const quote = (s: Awaited<ReturnType<typeof shop>>) =>
    s.op('analyticsRefundQuote', { orderId: s.orderId });

  it('a second dashboard refund of the same amount is no proof: all that is left leaves room for ours', async () => {
    const s = await gap();
    const second = { tx: s.tx(0), id: 'dash-2', amount: 500 };
    gw.sent.push(second);
    await s.confirm(second);
    expect(await quote(s)).toMatchObject({ refunded: 1000, refundable: 18700, held: 500 });
    await s.refund();
    expect(really()).toBe(20200);
    expect((await s.order()).status).toBe('delivered');
    await s.confirm(gw.sent[0]);
    expect(await s.counted()).toBe(20200);
    expect((await s.order()).status).toBe('refunded');
  });

  it('every way of giving money back stops at the same limit, and says why', async () => {
    const s = await gap();
    await s.withCustomer();
    const over = 19201;
    await expect(s.refund(over)).rejects.toMatchObject({ code: 'REFUND_HELD_UNTIL_CONFIRMED' });
    for (const way of ['amount', 'walletCredit'])
      await expect(
        s.op('refundBook', { orderId: s.orderId, refundKey: way, [way]: over })
      ).rejects.toThrow('REFUND_HELD_UNTIL_CONFIRMED');
    expect(await s.counted()).toBe(500);
    await s.op('refundBook', { orderId: s.orderId, refundKey: 'all', walletCredit: over - 1 });
    expect((await quote(s)).refundable).toBe(0);
  });

  it('a person who confirms the match frees the amount; another refund id does not, nor does another store', async () => {
    const s = await gap();
    const other = await gap();
    const claim = async (x: typeof s) =>
      (
        await x.q(
          `SELECT json_extract(details, '$.claimId') AS id FROM payment_events WHERE event_type = 'refund_initiated'`
        )
      )[0].id as string;
    const match = async (x: typeof s, claimId: string, providerRefundId: string) =>
      x.op('refundMatchClaim', {
        claimId,
        providerRefundId,
        actorUserId: 'owner',
        orderId: x.orderId,
      });
    await expect(match(s, await claim(s), 'dash-9')).rejects.toThrow('CLAIM_CLOSED');
    await expect(match(other, await claim(s), 'dash-1')).rejects.toThrow('CLAIM_NOT_FOUND');
    expect((await quote(s)).held).toBe(500);
    await match(s, await claim(s), 'dash-1');
    expect(await quote(s)).toMatchObject({ refunded: 500, refundable: 19700, held: 0 });
    expect(await quote(other)).toMatchObject({ refunded: 500, refundable: 19200, held: 500 });
  });

  it('still without proof after a day: reported once, with both amounts', async () => {
    const s = await gap();
    const held = async () => (await s.op('refundOverchargeSweep', {})).held;
    expect(await held()).toEqual([]);
    await s.age(25 * HOURS);
    expect(await held()).toEqual([
      { orderNumber: expect.any(String), claimedMinor: 500, confirmedMinor: 500 },
    ]);
    expect(await held()).toEqual([]);
  });

  it('the answer of the call itself is proof: nothing is held after an early confirmation', async () => {
    const s = await shop([20200]);
    gw.before = s.confirm;
    await s.refund(7000);
    expect(await quote(s)).toMatchObject({ refunded: 7000, refundable: 13200, held: 0 });
  });
});

describe('an order paid by two payments', () => {
  it('the whole smaller payment is confirmed while the call runs and the answer is lost: booked once', async () => {
    const s = await shop([5340, 10000]);
    gw.answer = 'lost';
    gw.before = s.confirm;
    await s.refund(undefined, 0).catch(() => undefined);
    gw.before = null;
    await s.q('DELETE FROM payment_event_log');
    await s.confirm(gw.sent[0]);
    await s.deliver();
    expect(await s.order()).toEqual({ status: 'delivered', payment_status: 'paid' });
    expect(await s.counted()).toBe(5340);
    expect(await s.effects()).toEqual(all(5340));
  });

  it('an InstaPay payment sent back in full does not refund the order while the card payment stands', async () => {
    const s = await shop([5340, 10000]);
    await s.q(`UPDATE payments SET provider = 'instapay' WHERE id = 'pay0'`);
    const record = () =>
      s.op('instapayRefundRecord', {
        orderId: s.orderId,
        amountMinor: 5340,
        reference: 'REF1',
        referenceKey: 'REF1',
        actorUserId: 'owner',
      });
    expect(await record()).toMatchObject({ duplicate: false, full: false, status: 'refunded' });
    expect(await record()).toMatchObject({ duplicate: true, full: false });
    expect(await s.order()).toEqual({ status: 'delivered', payment_status: 'paid' });
    expect(await s.counted()).toBe(5340);
    gw.answer = 'ok';
    await s.refund(undefined, 1);
    expect(really()).toBe(10000);
    expect(await s.order()).toEqual({ status: 'refunded', payment_status: 'refunded' });
    expect(await s.counted()).toBe(15340);
  });

  for (const via of ['admin', 'provider dashboard', 'late confirmation'])
    it(`refunding the smaller one leaves the order standing, the second one reverses it (${via})`, async () => {
      const s = await shop([5340, 10000]);
      const before = await s.stock();
      const back = async (i: number, amount: number) => {
        if (via === 'provider dashboard') gw.sent.push({ tx: s.tx(i), id: `dash-${i}`, amount });
        else {
          gw.answer = via === 'admin' ? 'ok' : 'lost';
          await s.refund(undefined, i).catch(() => undefined);
          await s.age(5 * HOURS);
        }
        if (via !== 'admin') await s.confirm(gw.sent.at(-1)!);
        await s.deliver();
      };
      await back(0, 5340);
      expect(await s.order()).toEqual({ status: 'delivered', payment_status: 'paid' });
      expect(await s.stock()).toBe(before);
      expect(await s.counted()).toBe(5340);
      // a refund made in the provider's dashboard has no document or entry until the merchant records it (unchanged)
      if (via !== 'provider dashboard') expect(await s.effects()).toEqual(all(5340));
      else expect((await s.effects()).timeline).toBe(5340);
      await back(1, 10000);
      expect(await s.order()).toEqual({ status: 'refunded', payment_status: 'refunded' });
      expect(await s.stock()).toBe(before + 1);
      expect(await s.counted()).toBe(really());
      expect(await s.effects()).toMatchObject({ books: 15340, documents: 15340 });
    });
});
