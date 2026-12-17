import { beforeAll, describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { ensurePlatformIndex } from './platform-index';
import {
  classifyPaymentEvent,
  explainPaymentEvent,
} from '../../../packages/shared/src/payment-event-words';

/**
 * PAYMENT-WORDS-1217: the events are the ones the REAL writers store on a real StoreDO (moneyOp), taken exactly as stored. Each stored
 * event is asserted against ONE row id, written by hand from what the writer did to the money (comments say what). The hand-made
 * table in tests/unit/payment-event-words.test.ts stays only for old event shapes. The list "event as stored -> sentence" is printed.
 */
const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
beforeAll(ensurePlatformIndex);
type Stub = ReturnType<typeof stubFor>;
const stubFor = (name: string) => e.STORE_DO.get(e.STORE_DO.idFromName(name));
type Answer = { ok: true; json: string } | { ok: false; code: string; status: number };
const op = async (stub: Stub, store: string, name: string, args: object) =>
  (await stub.moneyOp(store, name, encodeRpc(args))) as Answer;
const val = (a: Answer) => {
  if (!a.ok) throw new Error(`refused ${a.code}`);
  return decodeRpc<any>(a.json);
};
const COA: Array<[string, string]> = [
  ['1000', 'asset'],
  ['1200', 'asset'],
  ['2100', 'liability'],
  ['2150', 'liability'],
  ['4000', 'revenue'],
  ['4010', 'revenue'],
  ['5000', 'expense'],
];
interface Ctx {
  stub: Stub;
  store: string;
  ref: string;
  orderId: string;
  paymentId: string;
  total: number;
  do: (name: string, args: object) => Promise<any>;
  /** a signed payment delivery; `over` replaces fields of the input */
  pay: (eventId: string, over?: Record<string, unknown>, confirmed?: object) => Promise<any>;
  /** a refund delivery */
  refundNotice: (
    id: string,
    amount: number | null,
    status?: string,
    confirmed?: object,
    provider?: string
  ) => Promise<any>;
}
async function seed(store: string, provider = 'paymob'): Promise<Ctx> {
  const stub = stubFor(store);
  await op(stub, store, 'cancel', { orderId: 'nope' }); // binds the store
  await runInDurableObject(stub, (_i, s) => {
    s.storage.sql.exec(
      `INSERT INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Shop', ?, 'owner')`,
      store,
      store
    );
    s.storage.sql.exec(
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status, cost_price) VALUES ('p1', ?, 'Widget', 'widget', 1000, 20, 'active', 400)`,
      store
    );
    s.storage.sql.exec(
      `INSERT OR REPLACE INTO store_config (store_id, accounting_enabled) VALUES (?, 1)`,
      store
    );
    for (const [code, type] of COA)
      s.storage.sql.exec(
        `INSERT INTO accounts (id, store_id, code, name_en, type, is_system) VALUES (?, ?, ?, ?, ?, 1)`,
        `a${code}`,
        store,
        code,
        code,
        type
      );
  });
  const o = val(
    await op(stub, store, 'createOrder', {
      lines: [{ productId: 'p1', quantity: 3 }],
      shippingAddress: { phone: '01000000001' },
    })
  );
  const ref = `tx-${store}`;
  // `instapay-hold`: the InstaPay hold is opened by the scenario itself (instapayInitiate), no payment row yet
  const p =
    provider === 'instapay-hold'
      ? { paymentId: '' }
      : val(
          await op(stub, store, 'paymentCreate', {
            orderId: o.orderId,
            provider,
            amount: o.total,
            transactionId: ref,
          })
        );
  const c: Ctx = {
    stub,
    store,
    ref,
    orderId: o.orderId,
    paymentId: p.paymentId,
    total: o.total,
    // refund ids are made unique per store (the D1 entity index is shared by every store of this file)
    do: async (name, args) =>
      val(
        await op(
          stub,
          store,
          name,
          'refundId' in args ? { ...args, refundId: `${(args as any).refundId}-${store}` } : args
        )
      ),
    pay: (eventId, over = {}, confirmed) =>
      c.do('paymentWebhook', {
        input: {
          provider,
          eventId,
          providerRef: ref,
          kind: 'payment',
          status: 'completed',
          amount: o.total,
          currency: 'EGP',
          ...over,
        },
        confirmed,
      }),
    refundNotice: (id, amount, status = 'completed', confirmed, prov = provider) =>
      c.do('paymentWebhook', {
        input: {
          provider: prov,
          eventId: `rw-${id}-${status}`,
          providerRef: ref,
          kind: 'refund',
          refund: { refundId: `${id}-${store}`, status, amount },
        },
        confirmed,
      }),
  };
  return c;
}
interface Stored {
  event_type: string;
  from_status: string | null;
  to_status: string | null;
  details: string;
}
const stored = (stub: Stub) =>
  runInDurableObject(stub, (_i, s) =>
    s.storage.sql
      .exec(
        `SELECT event_type, from_status, to_status, details FROM payment_events ORDER BY created_at, rowid`
      )
      .toArray()
  ) as Promise<Stored[]>;
const asInput = (r: Stored) => ({
  eventType: r.event_type,
  fromStatus: r.from_status,
  toStatus: r.to_status,
  details: JSON.parse(r.details),
});
const LIST: string[] = [];

/** [scenario, what the writer did to the money, run, the stored events as `event_type:row` in order] */
const scenarios: Array<{
  name: string;
  money: string;
  provider?: string;
  run: (c: Ctx) => Promise<void>;
  want: string[];
  says?: Array<[number, string]>; // [event index, a fragment its English sentence must contain]
  never?: Array<[number, RegExp]>; // [event index, a word its English or Arabic sentence must NOT contain]
}> = [
  {
    name: 'webhook completed at the full amount',
    money: 'payment completed, order confirmed and paid',
    run: async c => void (await c.pay('w1')),
    want: ['created:created', 'webhook:received'],
  },
  {
    name: 'webhook completed SHORT',
    money: 'recorded in full on the payment, order NOT paid, payment stays pending (held)',
    run: async c => void (await c.pay('w1', { amount: 2000 })),
    want: ['created:created', 'reconciliation:held_amount'],
    never: [[1, /Paid|Received|تم الدفع/]],
    says: [[1, 'Expected amount: EGP 30.00']],
  },
  {
    name: 'webhook completed OVER',
    money: 'held like a short one: order NOT paid',
    run: async c => void (await c.pay('w1', { amount: 4000 })),
    want: ['created:created', 'reconciliation:held_amount'],
    never: [[1, /Paid|Received|تم الدفع/]],
  },
  {
    name: 'webhook completed in ANOTHER currency',
    money: 'held: order NOT paid',
    run: async c => void (await c.pay('w1', { currency: 'USD' })),
    want: ['created:created', 'reconciliation:held_currency'],
  },
  {
    name: 'webhook completed WITHOUT an amount',
    money: 'held: order NOT paid',
    run: async c => void (await c.pay('w1', { amount: null })),
    want: ['created:created', 'reconciliation:held_amount_missing'],
  },
  {
    name: 'status poll without an amount, then the signed webhook with the matching amount (finding 3)',
    money: 'poll: order paid but amount unverified; webhook: nothing moves, the amount is verified',
    run: async c => {
      await c.pay('status-poll:1', { amountUnverified: true });
      await c.pay('w2');
    },
    want: ['created:created', 'webhook:received_status_only', 'webhook:amount_verified'],
    never: [[2, /Nothing changed/i]],
  },
  {
    name: 'a DECLINED payment whose message carries a paid amount',
    money: 'payment failed; nothing paid',
    run: async c => void (await c.pay('w1', { status: 'failed' })),
    want: ['created:created', 'webhook:attempt_failed'],
    never: [[1, /\bPaid\b|Received|تم الدفع|وصلت/]],
    says: [[1, 'did not go through']],
  },
  {
    name: 'processing, then processing again',
    money: 'payment moves to processing; the repeat changes nothing',
    run: async c => {
      await c.pay('w1', { status: 'processing' });
      await c.pay('w2', { status: 'processing' });
    },
    want: ['created:created', 'webhook:status_moved', 'webhook:message_no_change'],
  },
  {
    name: 'a failed notice after the payment was captured',
    money: 'ignored: money already captured is never downgraded',
    run: async c => {
      await c.pay('w1');
      await c.pay('w2', { status: 'failed' });
    },
    want: ['created:created', 'webhook:received', 'webhook:ignored_downgrade'],
  },
  {
    name: 'refund requested in full, accepted by the provider',
    money: 'the refunded amount is claimed (full), then the provider gives a refund id',
    run: async c => {
      await c.pay('w1');
      const b = await c.do('refundBegin', {
        paymentId: c.paymentId,
        reason: 'customer changed their mind',
      });
      await c.do('refundComplete', { claimId: b.claimId, refundId: 'R1' });
    },
    want: [
      'created:created',
      'webhook:received',
      'refund_initiated:refund_requested_full',
      'refund_completed:refund_accepted',
    ],
    never: [[2, /\bRefunded\b|اترجّع/]],
  },
  {
    name: 'partial refund requested, refused by the provider, requested again, answer unknown',
    money: 'claim given back on the refusal; the second claim stands (it may have gone out)',
    run: async c => {
      await c.pay('w1');
      const b = await c.do('refundBegin', { paymentId: c.paymentId, amount: 1000 });
      await c.do('refundRelease', { claimId: b.claimId, reason: 'provider_rejected', error: 'no' });
      const b2 = await c.do('refundBegin', { paymentId: c.paymentId, amount: 1000 });
      await c.do('refundIndeterminate', { claimId: b2.claimId, error: 'timeout' });
    },
    want: [
      'created:created',
      'webhook:received',
      'refund_initiated:refund_requested_partial',
      'refund_failed:refund_failed',
      'refund_initiated:refund_requested_partial',
      'refund_indeterminate:refund_unknown',
    ],
    says: [[3, 'nothing was refunded by this request']],
  },
  {
    name: 'provider refund notice, partial, after a refund of ours (finding 1: booked)',
    money: 'refunded total raised by 1000, booked on the order',
    run: async c => {
      await c.pay('w1');
      const b = await c.do('refundBegin', { paymentId: c.paymentId, amount: 500 });
      await c.do('refundComplete', { claimId: b.claimId, refundId: 'R0' });
      await c.refundNotice('R1', 1000);
    },
    want: [
      'created:created',
      'webhook:received',
      'refund_initiated:refund_requested_partial',
      'refund_completed:refund_accepted',
      'webhook:refund_notice_partial',
    ],
  },
  {
    name: 'provider refund notice that brings the payment to fully refunded',
    money: 'the refunded total reaches the charge: refunded in full',
    run: async c => {
      await c.pay('w1');
      const b = await c.do('refundBegin', { paymentId: c.paymentId, amount: 500 });
      await c.do('refundComplete', { claimId: b.claimId, refundId: 'R0' });
      await c.refundNotice('R1', 2500);
    },
    want: [
      'created:created',
      'webhook:received',
      'refund_initiated:refund_requested_partial',
      'refund_completed:refund_accepted',
      'webhook:refund_notice_full',
    ],
  },
  {
    name: 'refund notice whose amount is more than the payment has left',
    money:
      'NOT booked (held): the refunded total does not move, although the notice states an amount',
    run: async c => {
      await c.pay('w1');
      const b = await c.do('refundBegin', { paymentId: c.paymentId, amount: 1000 });
      await c.do('refundComplete', { claimId: b.claimId, refundId: 'R0' });
      await c.refundNotice('R1', 3000);
    },
    want: [
      'created:created',
      'webhook:received',
      'refund_initiated:refund_requested_partial',
      'refund_completed:refund_accepted',
      'webhook:refund_notice_held_amount',
    ],
    never: [[4, /\bRefund recorded\b|\bRefunded\b|اترجّع|الاسترداد اتسجّل/]],
    says: [[4, 'Amount in the message: EGP 30.00']],
  },
  {
    name: 'Kashier: notice under an id we do not know while our own refund is open (finding 1: HELD)',
    money: 'NOT booked: the refunded total does not move',
    provider: 'kashier',
    run: async c => {
      await c.pay('w1', {}, { kind: 'payment', status: 'SUCCESS' });
      const b = await c.do('refundBegin', { paymentId: c.paymentId, amount: 1000 });
      await c.do('refundComplete', { claimId: b.claimId, refundId: 'API-ID' });
      await c.refundNotice('WEBHOOK-ID', 1000, 'completed', { kind: 'refund', status: 'SUCCESS' });
    },
    want: [
      'created:created',
      'webhook_confirmed:confirmed_match',
      'webhook:received',
      'refund_initiated:refund_requested_partial',
      'refund_completed:refund_accepted',
      'webhook_confirmed:confirmed_match',
      'webhook:refund_notice_held_open_claim',
    ],
    never: [[6, /\bRefund recorded\b|\bRefunded\b|اترجّع/]],
  },
  {
    name: 'refund notice that matches a refund we sent (absorbed)',
    money: 'the open request is consumed; the refunded total does not rise twice',
    run: async c => {
      await c.pay('w1');
      const b0 = await c.do('refundBegin', { paymentId: c.paymentId, amount: 500 });
      await c.do('refundComplete', { claimId: b0.claimId, refundId: 'R0' });
      await c.do('refundBegin', { paymentId: c.paymentId, amount: 1000 });
      await c.refundNotice('R1', 1000);
    },
    want: [
      'created:created',
      'webhook:received',
      'refund_initiated:refund_requested_partial',
      'refund_completed:refund_accepted',
      'refund_initiated:refund_requested_partial',
      'refund_webhook_absorbed:refund_absorbed',
      'webhook:refund_notice_matched',
    ],
  },
  {
    name: 'refund notice completed without an amount',
    money: 'NOT booked: the refunded total is not raised',
    run: async c => {
      await c.pay('w1');
      const b = await c.do('refundBegin', { paymentId: c.paymentId, amount: 500 });
      await c.do('refundComplete', { claimId: b.claimId, refundId: 'R0' });
      await c.refundNotice('R1', null);
    },
    want: [
      'created:created',
      'webhook:received',
      'refund_initiated:refund_requested_partial',
      'refund_completed:refund_accepted',
      'webhook:refund_notice_held_amount',
    ],
    never: [[4, /\bRefund recorded\b|\bRefunded\b|اترجّع/]],
  },
  {
    name: 'refund notice on a payment with no refund of ours before it',
    money: 'NOT booked',
    run: async c => {
      await c.pay('w1');
      await c.refundNotice('X1', 1000);
    },
    // the writer BOOKS it (the payment goes completed -> partially_refunded): a partial one, never "fully refunded"
    want: ['created:created', 'webhook:received', 'webhook:refund_notice_partial'],
    never: [[2, /fully refunded|بالكامل/]],
  },
  {
    name: 'refund notices that are failed, then pending (a first pending one writes no event: it equals the stored status)',
    money: 'nothing booked',
    run: async c => {
      await c.pay('w1');
      await c.refundNotice('P1', 1000, 'failed');
      await c.refundNotice('P2', 1000, 'pending');
    },
    want: [
      'created:created',
      'webhook:received',
      'webhook:refund_notice_failed',
      'webhook:refund_notice_pending',
    ],
    never: [
      [2, /\bRefunded\b|\bRefund recorded\b|اترجّع/],
      [3, /\bRefunded\b|\bRefund recorded\b|اترجّع/],
    ],
  },
  {
    name: 'the merchant records an InstaPay refund (finding 2), partial then the rest',
    money:
      'the money was already sent by the merchant: recorded, the payment raised to partly then fully refunded',
    provider: 'instapay',
    run: async c => {
      await c.pay('w1');
      await c.do('instapayRefundRecord', {
        orderId: c.orderId,
        referenceKey: 'IP-1',
        amountMinor: 1000,
        record: { reference: 'IP-1' },
        actorUserId: 'staff-1',
      });
      await c.do('instapayRefundRecord', {
        orderId: c.orderId,
        referenceKey: 'IP-2',
        amountMinor: 2000,
        record: { reference: 'IP-2' },
        actorUserId: 'staff-1',
      });
    },
    want: [
      'created:created',
      'webhook:received',
      'refund:instapay_refund_partial',
      'refund:instapay_refund_full',
    ],
    says: [
      [2, 'The store recorded a refund it sent'],
      [2, 'Amount sent: EGP 10.00'],
    ],
    never: [[2, /merchant_recorded_instapay_refund/]],
  },
  {
    name: 'the merchant marks the order refunded outside a provider',
    money: 'each captured payment marked refunded for what was left',
    run: async c => {
      await c.pay('w1');
      await c.do('manualRefundRecord', {
        orderId: c.orderId,
        method: 'cash',
        actorUserId: 'staff-1',
      });
    },
    want: ['created:created', 'webhook:received', 'status_change:refund_store_recorded'],
  },
  {
    name: 'a late payment after the order moved to cash, then partial, rest, and an amount-less refund of it (finding 7)',
    money:
      'the capture is recorded in the metadata only, the order is NOT paid twice; refunds of it are metadata only',
    run: async c => {
      await c.pay('w1', { status: 'failed' });
      await c.do('paymentCreate', { orderId: c.orderId, provider: 'cod', amount: c.total });
      await c.pay('w2'); // the capture through the old link
      await c.pay('w3', { status: 'failed' }); // a later notice about it
      await c.refundNotice('L1', 1000);
      await c.refundNotice('L2', 2000);
      await c.refundNotice('L3', null);
    },
    want: [
      'created:created',
      'webhook:attempt_failed',
      'status_change:switched_to_cash',
      'created:created',
      'reconciliation:late_capture_held',
      'webhook:ignored_late_held',
      'late_capture_refunded:late_refund_partial',
      'late_capture_refunded:late_refund_full',
      'late_capture_refunded:late_refund_no_amount',
    ],
    says: [
      [4, 'Check whether it was already refunded'],
      [6, 'Part of the late payment'],
    ],
    never: [
      [6, /in full|بالكامل/],
      [8, /was refunded in full|بالكامل/],
    ],
  },
  {
    name: 'Kashier: the delivery says completed, the gateway says failed',
    money: 'the gateway record is applied: payment failed',
    provider: 'kashier',
    run: async c => void (await c.pay('w1', {}, { kind: 'payment', status: 'FAILURE' })),
    want: ['created:created', 'webhook_corrected:corrected_status', 'webhook:attempt_failed'],
    says: [[1, 'record was used']],
  },
  {
    name: 'Kashier: the delivery says payment, the gateway says refund (finding 6)',
    money: 'NOTHING applied (held for a human)',
    provider: 'kashier',
    run: async c => void (await c.pay('w1', {}, { kind: 'refund', status: 'SUCCESS' })),
    want: ['created:created', 'webhook_corrected:corrected_kind'],
    never: [[1, /record was used|تم الدفع/]],
    says: [[1, 'Nothing was applied']],
  },
  {
    name: 'a short message held, then the FULL amount stated by a later signed message',
    money: 'held at first (order not paid); the second message completes it and the order is paid',
    run: async c => {
      await c.pay('w1', { amount: 2000 });
      await c.pay('w2');
    },
    want: ['created:created', 'reconciliation:held_amount', 'webhook:received'],
    never: [[1, /\bPaid\b|Received|تم الدفع/]],
  },
  {
    name: 'a short message held, then the FULL amount stated by a status check',
    money: 'held at first (order not paid); the check states the full amount and the order is paid',
    run: async c => {
      await c.pay('w1', { amount: 2000 });
      await c.pay(`status-poll:${c.ref}:completed`, {}, { kind: 'payment', status: 'SUCCESS' });
    },
    want: [
      'created:created',
      'reconciliation:held_amount',
      'webhook_confirmed:confirmed_match',
      'webhook:received',
    ],
  },
  {
    name: 'a status check that STATES the amount (no earlier message)',
    money: 'payment completed at the amount the check stated, order paid',
    run: async c =>
      void (await c.pay(
        `status-poll:${c.ref}:completed`,
        {},
        { kind: 'payment', status: 'SUCCESS' }
      )),
    want: ['created:created', 'webhook_confirmed:confirmed_match', 'webhook:received'],
  },
  {
    name: 'a status check with no amount, then a SHORT signed message',
    money: 'order paid on our amount (unverified); the short message is then held, nothing moves',
    run: async c => {
      await c.pay(
        `status-poll:${c.ref}:completed`,
        { amountUnverified: true },
        { kind: 'payment', status: 'SUCCESS' }
      );
      await c.pay('w2', { amount: 2000 });
    },
    want: [
      'created:created',
      'webhook_confirmed:confirmed_match',
      'webhook:received_status_only',
      'reconciliation:held_amount',
    ],
  },
  {
    name: 'a refund through the provider with a person reason, recorded as the route records it',
    money:
      'the refund is sent and the payment is raised to refunded; the event keeps the typed reason',
    run: async c => {
      await c.pay('w1');
      const b = await c.do('refundBegin', {
        paymentId: c.paymentId,
        reason: 'item arrived broken',
      });
      await c.do('refundComplete', { claimId: b.claimId, refundId: 'R1' });
      await c.do('paymentEventRecord', {
        paymentId: c.paymentId,
        orderId: c.orderId,
        eventType: 'refund',
        fromStatus: 'completed',
        toStatus: 'refunded',
        provider: 'paymob',
        details: {
          refundId: 'R1',
          amount: c.total,
          reason: 'item arrived broken',
          initiatedBy: 'owner',
        },
      });
    },
    want: [
      'created:created',
      'webhook:received',
      'refund_initiated:refund_requested_full',
      'refund_completed:refund_accepted',
      'refund:refund_recorded_full',
    ],
    says: [[4, 'item arrived broken']],
  },
  {
    name: 'a partial refund through the provider with a person reason',
    money: 'the payment is raised to partly refunded',
    run: async c => {
      await c.pay('w1');
      await c.do('paymentEventRecord', {
        paymentId: c.paymentId,
        orderId: c.orderId,
        eventType: 'refund',
        fromStatus: 'completed',
        toStatus: 'partially_refunded',
        provider: 'paymob',
        details: { refundId: 'R1', amount: 1000, reason: 'one item missing', initiatedBy: 'owner' },
      });
    },
    want: ['created:created', 'webhook:received', 'refund:refund_recorded_partial'],
    never: [[2, /fully|بالكامل/]],
  },
  {
    name: 'cash collected on delivery',
    money: 'the COD payment is completed and the order paid',
    provider: 'cod',
    run: async c => {
      await c.do('orderStatus', { orderId: c.orderId, status: 'confirmed' });
      await c.do('orderStatus', { orderId: c.orderId, status: 'shipped' });
      await c.do('orderStatus', { orderId: c.orderId, status: 'delivered' });
    },
    want: ['created:created', 'status_change:cod_recorded'],
  },
  {
    name: 'the store confirms an InstaPay transfer',
    money: 'the hold is confirmed and the payment completed',
    provider: 'instapay-hold',
    run: async c => {
      await c.do('instapayInitiate', { orderId: c.orderId, expiresAt: Date.now() + 3_600_000 });
      await c.do('confirmPayment', { orderId: c.orderId, actorUserId: 'staff-1' });
    },
    want: ['created:created', 'admin_action:store_confirmed_transfer'],
  },
  {
    name: 'an InstaPay hold expires',
    money: 'the unconfirmed hold is cancelled and the payment failed',
    provider: 'instapay-hold',
    run: async c => {
      await c.do('instapayInitiate', { orderId: c.orderId, expiresAt: Date.now() - 1000 });
      await c.do('expireHold', { orderId: c.orderId });
    },
    want: ['created:created', 'status_change:instapay_expired'],
  },
  {
    name: 'an InstaPay receipt is submitted, then rejected by the store',
    money: 'nothing moves: the payment stays pending, the hold restarts',
    provider: 'instapay-hold',
    run: async c => {
      await c.do('instapayInitiate', { orderId: c.orderId, expiresAt: Date.now() + 3_600_000 });
      const d = await c.do('receiptCreate', {
        orderId: c.orderId,
        storageKey: `k-${c.store}`,
        mimeType: 'image/png',
        sizeBytes: 10,
        sha256: `sha-${c.store}`,
      });
      await c.do('receiptSubmit', {
        orderId: c.orderId,
        receiptId: d.id,
        referenceKey: `ref-${c.store}`,
        flags: [],
        extractionStatus: 'pending',
        expectedAmountMinor: c.total,
        expectedReceiver: null,
        fields: {
          amountMinor: c.total,
          reference: `ref-${c.store}`,
          transferredAt: Date.now(),
          payerName: null,
          payerAddress: null,
          payerMobile: null,
          payerBank: null,
          receiverName: null,
          receiverHandle: null,
          receiverMobile: null,
          note: null,
        },
      });
      await c.do('receiptReject', {
        orderId: c.orderId,
        receiptId: d.id,
        note: 'the reference is wrong',
        actorId: 'staff-1',
      });
    },
    want: ['created:created', 'status_change:receipt_submitted', 'admin_action:receipt_rejected'],
    never: [
      [1, /\bPaid\b|Confirmed|تم الدفع/],
      [2, /\bPaid\b|Confirmed|تم الدفع/],
    ],
  },
];

describe('PAYMENT-WORDS-1217 the events the real writers store, each against one exact row', () => {
  let n = 0;
  for (const sc of scenarios)
    it(`${sc.name}: ${sc.money}`, async () => {
      const c = await seed(`pew-${++n}`, sc.provider ?? 'paymob');
      await sc.run(c);
      const rows = await stored(c.stub);
      const got = rows.map(r => `${r.event_type}:${classifyPaymentEvent(asInput(r))}`);
      rows.forEach((r, i) => {
        if (got[i].endsWith(':created') && i > 0) return; // the "created" row is the same everywhere
        const en = explainPaymentEvent(asInput(r), 'en');
        const ar = explainPaymentEvent(asInput(r), 'ar');
        const stored = `${r.event_type} \`${r.from_status ?? '-'} > ${r.to_status ?? '-'}\` ${r.details.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '<id>')}`;
        const said = (x: ReturnType<typeof explainPaymentEvent>) =>
          [x.headline, ...x.notes].join('. ').replace(/\|/g, '/');
        LIST.push(
          `| ${sc.name.slice(0, 60)} | ${stored.replace(/\|/g, '/')} | ${got[i].split(':')[1]} (${en.tone}${en.chip ? ', chip' : ''}) | ${said(en)} | ${said(ar)} |`
        );
      });
      expect(got).toEqual(sc.want);
      // an amount is labelled "in the message" only when the message stated it: a status check that stated no amount stores OUR
      // amount, and an amount-less refund notice stores 0: neither is ever shown as something a message said
      for (const r of rows) {
        const d = JSON.parse(r.details);
        const ours = d.reason === 'confirmed_by_status_only' || d.amountUnverified === true;
        for (const l of ['en', 'ar'] as const) {
          const x = explainPaymentEvent(asInput(r), l);
          const text = [x.headline, ...x.notes].join(' | ');
          if (ours)
            expect(text, `${l}: our amount shown as the message's`).not.toMatch(
              /in the message|في الرسالة/
            );
          if (classifyPaymentEvent(asInput(r)) === 'late_refund_no_amount')
            expect(text, `${l}: a refund amount shown for a notice without one`).not.toMatch(
              /Refund amount in this notice|مبلغ الاسترداد في الإشعار/
            );
        }
      }
      for (const [i, frag] of sc.says ?? [])
        expect(
          [
            explainPaymentEvent(asInput(rows[i]), 'en').headline,
            ...explainPaymentEvent(asInput(rows[i]), 'en').notes,
          ].join(' | ')
        ).toContain(frag);
      for (const [i, bad] of sc.never ?? [])
        for (const l of ['en', 'ar'] as const) {
          const x = explainPaymentEvent(asInput(rows[i]), l);
          expect([x.headline, ...x.notes].join(' | '), `${l} sentence of event ${i}`).not.toMatch(
            bad
          );
        }
    });
  // flip SHOW to true to print the list "event as stored -> sentence" (pasted into docs/plans/2026-12-17-payment-event-words.md)
  const SHOW = false as boolean;
  it('the list: event as stored to sentence', () => {
    if (SHOW) throw new Error(`PEWLIST\n${LIST.join('\n')}`);
  });
});
