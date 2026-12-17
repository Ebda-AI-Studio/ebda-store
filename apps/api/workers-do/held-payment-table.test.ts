import { beforeAll, describe, expect, it, vi } from 'vitest';
import { env, applyD1Migrations, runInDurableObject } from 'cloudflare:test';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';
import {
  TABLE,
  TOTAL,
  answerStates,
  messageStates,
  type Answer,
  type Message,
  type Row,
  type Step,
} from '../../../tests/fixtures/held-payment-table';

// THE TABLE (tests/fixtures/held-payment-table.ts) run on a real StoreDO: every order of a signed message and a status
// answer ends in the state the table names, the order is paid at most once, and two steps at once end in one of the two
// orders' states. The signed messages go through the real engine; the answers through the real confirm service the
// "Refresh payment" route calls.
vi.mock('../src/lib/inngest/client', () => ({
  inngest: { send: vi.fn(async () => undefined), createFunction: () => ({}) },
}));
const sendAlert = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('../src/services/alerts.service', () => ({ sendAlert }));

import '../src/lib/store-scope-resolver';
import { V2ProviderBridge } from '../src/services/payment-providers/v2-bridge';
import { createKashierProvider } from '../src/services/payment-providers/kashier.provider';
import { confirmPaymentFromProviderStatus } from '../src/services/payment-confirm.service';
import { storeMoney } from '../src/lib/repo-factory';

const e = env as unknown as {
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: DurableObjectNamespace<StoreDO>;
};
const NOW = Date.now();
let n = 0;

async function shop() {
  const id = `tbl-${++n}`;
  await e.PLATFORM_DB.prepare(
    "INSERT INTO stores (id, name, slug, owner_id, storage_backend, status, created_at, updated_at) VALUES (?1, 'S', ?1, 'owner', 'do', 'active', ?2, ?2)"
  )
    .bind(id, NOW)
    .run();
  const stub = e.STORE_DO.get(e.STORE_DO.idFromName(id));
  await stub.seed({
    store: { id, slug: id, name: id, currency: 'EGP', createdAt: NOW, updatedAt: NOW },
    products: [],
  });
  await runInDurableObject(stub, (_i, s) => {
    s.storage.sql.exec(
      `INSERT INTO orders (id, store_id, order_number, status, payment_status, subtotal, total, currency, shipping_address, billing_address, created_at, updated_at)
       VALUES ('o1', ?, 'ORD-1', 'pending', 'unpaid', ?, ?, 'EGP', '{}', '{}', ?, ?)`,
      id,
      TOTAL,
      TOTAL,
      NOW,
      NOW
    );
    s.storage.sql.exec(
      `INSERT INTO payments (id, order_id, provider, status, amount, currency, transaction_id, metadata, created_at, updated_at)
       VALUES ('p1', 'o1', 'kashier', 'pending', ?, 'EGP', 'tx-1', '{}', ?, ?)`,
      TOTAL,
      NOW,
      NOW
    );
  });
  const read = () =>
    runInDurableObject(stub, (_i, s) => ({
      orderPaid: s.storage.sql.exec(`SELECT payment_status AS p FROM orders`).one().p === 'paid',
      hold:
        (
          JSON.parse(
            s.storage.sql.exec(`SELECT metadata AS m FROM payments`).one().m as string
          ) as { amountMismatch?: boolean }
        ).amountMismatch === true,
      paymentStatus: s.storage.sql.exec(`SELECT status AS p FROM payments`).one().p as string,
      paidAmount: (
        JSON.parse(s.storage.sql.exec(`SELECT metadata AS m FROM payments`).one().m as string) as {
          paidAmount?: number | null;
        }
      ).paidAmount,
      heldEvents: s.storage.sql
        .exec(`SELECT count(*) AS n FROM payment_events WHERE details LIKE '%held_stays_held%'`)
        .one().n as number,
    }));
  return { id, read };
}

let paidFanouts = 0;
const message = async (store: string, m: Message, i: number) => {
  const money = await storeMoney(store);
  const r = await money!.paymentWebhook({
    input: {
      provider: 'kashier',
      eventId: `kashier:tx-1:SUCCESS:${i}:${m}`,
      providerRef: 'tx-1',
      kind: 'payment',
      status: 'completed',
      ...messageStates(m),
    },
    confirmed: { kind: 'payment', status: 'SUCCESS' },
  });
  if ((r.postCommit as string[] | undefined)?.includes('order_paid')) paidFanouts++;
};
// What the gateway answers to "Refresh payment". `orderTotalOnly` is produced by the REAL Kashier adapter and the real v2
// bridge from an order entry that carries only the order's own amount (no captured field): the answer the confirm service
// reads is whatever the adapters make of it, so a fallback to the order total shows up here.
const providerStatusFor = async (a: Answer) => {
  if (a === 'orderTotalOnly')
    return new V2ProviderBridge(
      createKashierProvider({
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              status: 'SUCCESS',
              data: [
                { merchantOrderId: 'tx-1', orderId: 'u-1', status: 'CAPTURED', amount: '100.00' },
              ],
              pagination: { page: 1, pages: 1 },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          ),
      }),
      { mode: 'sandbox', merchantId: 'MID-1', apiKey: 'k', secretKey: 's' }
    ).getPaymentStatus('tx-1');
  return {
    success: true,
    provider: 'kashier',
    transactionId: 'tx-1',
    invoiceId: 'tx-1',
    status: 'completed',
    amount: 0,
    currency: 'EGP',
    ...answerStates(a),
  };
};
const answer = async (store: string, a: Answer, readOrderPaid: () => Promise<boolean>) => {
  // the route reads the order, then asks the service
  const paid = await readOrderPaid();
  const r = await confirmPaymentFromProviderStatus({
    payment: {
      id: 'p1',
      status: 'pending',
      provider: 'kashier',
      metadata: {},
      amount: TOTAL,
      currency: 'EGP',
      transactionId: 'tx-1',
    },
    order: { id: 'o1', storeId: store, paymentStatus: paid ? 'paid' : 'unpaid', locale: null },
    providerStatus: (await providerStatusFor(a)) as never,
    source: 'admin_refresh',
    triggeredByUserId: 'u1',
  });
  if (r.statusChanged && r.paymentStatus === 'paid') paidFanouts++;
  // an answer never says paid unless the order IS paid (the endpoint answers from this result)
  if (r.paymentStatus === 'paid') expect(await readOrderPaid()).toBe(true);
};

const run = async (store: string, read: () => Promise<{ orderPaid: boolean }>, steps: Step[]) => {
  const readPaid = async () => (await read()).orderPaid;
  for (const [i, s] of steps.entries())
    await ('m' in s ? message(store, s.m, i) : answer(store, s.a, readPaid));
};

beforeAll(async () => {
  setCfBindings(e as unknown as CfBindings);
  await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never).catch(
    () => undefined
  );
});

describe('the table: a signed message and a status answer, every order', () => {
  it.each(TABLE.map(r => [r.name, r] as const))('%s', async (_n, row) => {
    const s = await shop();
    paidFanouts = 0;
    await run(s.id, s.read, row.steps);
    const end = await s.read();
    expect({ paid: end.orderPaid, hold: end.hold }).toEqual(row.end);
    expect(paidFanouts).toBe(row.end.paid ? 1 : 0); // paid exactly once, or not at all
  });

  it('a held payment polled with nothing stated many times: ONE held event, ONE alert', async () => {
    const s = await shop();
    await message(s.id, 'short', 0);
    sendAlert.mockClear();
    for (let i = 0; i < 5; i++)
      await answer(s.id, 'unstated', async () => (await s.read()).orderPaid);
    expect((await s.read()).heldEvents).toBe(1);
    expect(sendAlert).toHaveBeenCalledTimes(1);
  });

  it('a short amount found by a refresh is stored as a hold: ONE event, ONE alert, and a later unstated answer cannot settle it', async () => {
    const s = await shop();
    sendAlert.mockClear();
    paidFanouts = 0;
    for (const a of ['short', 'short', 'unstated', 'unstated'] as const)
      await answer(s.id, a, async () => (await s.read()).orderPaid);
    const end = await s.read();
    expect(end).toMatchObject({ orderPaid: false, hold: true });
    expect(sendAlert).toHaveBeenCalledTimes(2); // the short statement once, the unstated answer once
    // each alert is keyed by its ORDER, so a second held order in the same store is not swallowed by the throttle
    for (const [opts] of sendAlert.mock.calls as unknown as [{ throttleBy?: string }][])
      expect(opts.throttleBy).toBe('o1');
  });

  it('ids already stored on payments keep their meaning: an old answer is no second settlement and no second event', async () => {
    const s = await shop();
    const money = (await storeMoney(s.id))!;
    const poll = (eventId: string, extra: Record<string, unknown>) =>
      money.paymentWebhook({
        input: {
          provider: 'kashier',
          eventId,
          providerRef: 'tx-1',
          kind: 'payment',
          status: 'completed',
          amount: TOTAL,
          currency: 'EGP',
          ...extra,
        },
        confirmed: { kind: 'payment', status: 'SUCCESS' },
      });
    const eventCount = () =>
      e.STORE_DO.get(e.STORE_DO.idFromName(s.id)) &&
      runInDurableObject(
        e.STORE_DO.get(e.STORE_DO.idFromName(s.id)),
        (_i, st) =>
          st.storage.sql
            .exec(
              `SELECT count(*) AS n FROM payment_events WHERE event_type <> 'webhook_confirmed'`
            )
            .one().n as number
      );
    // production: the first poll filed the OLD id (`status-poll:<ref>:completed`) and confirmed the order
    const first = await poll('status-poll:tx-1:completed', { amountUnverified: true });
    expect(first.outcome).toBe('applied');
    const before = await eventCount();
    // the same answer again under the old id is a replay; under the new ids it is ignored (it tells the payment nothing)
    expect((await poll('status-poll:tx-1:completed', { amountUnverified: true })).outcome).toBe(
      'replayed'
    );
    const again = await poll('status-poll:tx-1:completed:unstated', { amountUnverified: true });
    expect(again.outcome).toBe('ignored');
    expect(again.postCommit ?? []).toEqual([]);
    expect(await eventCount()).toBe(before); // no second settlement event (the gateway-confirmation line is a log)
    expect((await s.read()).orderPaid).toBe(true);
    // a matching amount stated later still VERIFIES the status-only capture, once
    expect((await poll('status-poll:tx-1:completed:10000:EGP', {})).outcome).toBe('applied');
    expect((await poll('status-poll:tx-1:completed:10000:EGP', {})).outcome).toBe('replayed');
    expect(
      (await poll('status-poll:tx-1:completed:unstated', { amountUnverified: true })).outcome
    ).toBe('replayed');
  });

  // a held payment polled with a FAILED / EXPIRED / CANCELLED answer: the money fact stays (recorded amount, the hold, the payment
  // state), one event and one alert; a later answer stating the amount due still settles it
  it.each(['failed', 'expired', 'cancelled'] as const)(
    'a %s answer for a held payment keeps the recorded amount and the hold, and alerts once',
    async status => {
      const s = await shop();
      await message(s.id, 'short', 0);
      const before = await s.read();
      expect(before).toMatchObject({ hold: true, paidAmount: TOTAL - 1000 });
      sendAlert.mockClear();
      for (let i = 0; i < 3; i++) {
        const r = await confirmPaymentFromProviderStatus({
          payment: {
            id: 'p1',
            status: 'pending',
            provider: 'kashier',
            metadata: {},
            amount: TOTAL,
            currency: 'EGP',
            transactionId: 'tx-1',
          },
          order: { id: 'o1', storeId: s.id, paymentStatus: 'unpaid', locale: null },
          providerStatus: {
            success: true,
            provider: 'kashier',
            transactionId: 'tx-1',
            invoiceId: 'tx-1',
            status,
            amount: 0,
            currency: 'EGP',
          } as never,
          source: 'admin_refresh',
          triggeredByUserId: 'u1',
        });
        expect(r.statusChanged).toBe(false);
      }
      expect(await s.read()).toMatchObject({
        orderPaid: false,
        hold: true,
        paidAmount: TOTAL - 1000,
        paymentStatus: before.paymentStatus,
      });
      expect(sendAlert).toHaveBeenCalledTimes(1); // one alert for the contradiction, not one per poll
      await message(s.id, 'matching', 1); // the amount due, stated by a signed message, still settles it
      expect(await s.read()).toMatchObject({ orderPaid: true, hold: false });
    }
  );

  const pairs = TABLE.filter(r => r.steps.length === 2);
  const pairKey = (r: Row) => r.steps.map(s => ('m' in s ? 'm' : 'a')).join('');
  it.each(pairs.map(r => [r.name, r] as const))('two at once: %s', async (_n, row) => {
    // the same two steps in either order: the end state is one of the two orders' end states
    const [x, y] = row.steps;
    const other = pairs.find(
      r =>
        pairKey(r) !== pairKey(row) &&
        JSON.stringify(r.steps.slice().reverse()) === JSON.stringify(row.steps)
    );
    const allowed = [row.end, ...(other ? [other.end] : [])];
    // a short answer that read the order as unpaid just before a matching message paid it is recorded on the captured
    // payment as a flag (the order stays paid, an alert asks for a look): the money fact is kept, nothing is lost
    if (
      row.steps.some(st => 'a' in st && st.a === 'short') &&
      row.steps.some(st => 'm' in st && st.m === 'matching')
    )
      allowed.push({ paid: true, hold: true });
    const s = await shop();
    paidFanouts = 0;
    const readPaid = async () => (await s.read()).orderPaid;
    await Promise.all(
      [x!, y!].map((st, i) => ('m' in st ? message(s.id, st.m, i) : answer(s.id, st.a, readPaid)))
    );
    const end = await s.read();
    expect(allowed).toContainEqual({ paid: end.orderPaid, hold: end.hold });
    expect(paidFanouts).toBeLessThanOrEqual(1);
  });
});
