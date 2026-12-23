// StoreDO payments (Phase 3.3): payment rows, the in-band refund claim -> provider -> outcome protocol, and
// `applyPaymentEvent` for payment + refund webhooks (Kashier, Paymob, Fawry) and the InstaPay merchant confirm / expiry.
// Port of apps/api/src/services/payment-providers/payment.factory.ts (PaymentService.refund claim/release, the webhook
// branches), instapay.service.ts confirm/expireOne and refund-settlement.ts (shared, one implementation).
//
// Invariants (each has a workerd concurrency test):
//   - a webhook is applied ONCE per (provider, eventId): `payment_event_log` is written in the same section as the effects;
//   - nothing the gateway has not confirmed is applied (Ruling PROVIDERS-17): a provider in CONFIRM_BEFORE_APPLY needs a
//     `confirm` dependency and ONLY its answer is applied; no answer = nothing written (the caller retries);
//   - a refund CLAIM (amount + `refund_initiated` event) is committed BEFORE the provider call; the provider id and the
//     `refund_completed` event are written together AFTER it. A settle webhook that outruns that write is reconciled
//     with the OLDEST young unconsumed claim of the same amount, which it CONSUMES in its own section (an `absorbed`
//     event carrying the claim id), so a second genuine refund of the same amount is never swallowed;
//   - the cumulative cap: a claim cannot exceed the payment's remaining balance; webhook totals only rise through
//     `resolveRefundSettlement`; partial bookings are bounded by what the order captured (refundOrder);
//   - every effect is one `transactionSync`; external I/O (provider call, confirm) happens outside it.
// Money is integer piastres. Alerts/fan-outs are RETURNED for the Worker to send after the commit (never fired here).
import { AWAITING_PAYMENT_CONFIRMATION } from '../../../shared/src/payments';
import { ORDER_STATUS_TRANSITIONS } from '../../../shared/src/order-status-transitions';
import {
  IN_FLIGHT_CLAIM_WINDOW_MS,
  REFUND_EVENT_IDS_KEY,
  REFUND_STATUS_BY_ID_KEY,
  appendRefundEventId,
  correlateSettleNotice,
  executedClaimForRefundId,
  isRefundEventAlreadySeen,
  readAccountedRefundEventIds,
  recordRefundStatus,
  resolveRefundSettlement,
  selectInFlightClaims,
  selectOpenExecutedClaims,
} from '../../../shared/src/refunds/refund-settlement';
import { cancelOrder, refundOrder, REFUND_FEE_HELD_MARKER } from './refund';
import { issueCodReceiptTolerant, deferredReceiptMethod } from './fiscal';
import { settleRefundTender } from './ledger';
import {
  assertRefundable,
  availableToRefund,
  heldBack,
  heldRefunds,
  MATCH_CONFIRMED,
  queueMoneyAlert,
  refundableBalance,
  refundHeld,
} from './refundable';
import { approveSubmittedReceipts, ensureReceiptSchema } from './instapay-receipts';
import { MoneyError, type SyncSql } from './sync-sql';

export const REFUND_CLAIM_EVENT = 'refund_initiated';
export const REFUND_EXECUTED_EVENT = 'refund_completed';
export const REFUND_RELEASED_EVENT = 'refund_failed';
export const REFUND_INDETERMINATE_EVENT = 'refund_indeterminate';
export const REFUND_RECONCILED_EVENT = 'refund_reconciled';
/** A settle webhook reconciled with (and CONSUMED) a claim: `details = { claimId, refundId, amount }`. */
export const REFUND_ABSORBED_EVENT = 'refund_webhook_absorbed';
export const REFUND_REVIEW_EVENT = 'refund_reconcile_review';
const CLOSING_EVENTS = [
  REFUND_EXECUTED_EVENT,
  REFUND_RELEASED_EVENT,
  REFUND_INDETERMINATE_EVENT,
  REFUND_RECONCILED_EVENT,
  REFUND_ABSORBED_EVENT,
];
const AMOUNT_TOLERANCE_FILS = 5;
/** `via` of a `refund_completed` event that a confirmation wrote; the provider's own answer to the call has no `via`. */
const VIA_CONFIRMATION = 'provider_confirmation';

interface UnansweredClaim {
  claimId: string;
  amount: number;
  createdAt: number;
  reconciled: boolean;
}
/**
 * Claims whose amount is already counted and whose outcome the provider still owes us, oldest first: timed out, or no outcome
 * recorded once the call must be over. The provider's confirmation settles one of them at ANY age, so it is never added on top.
 * `reconciled`: the merchant settled the return by hand; only a confirmation of exactly that amount belongs to it.
 */
function unansweredClaims(
  events: readonly { eventType: string; createdAt: number; details: Record<string, unknown> }[],
  now: number
): UnansweredClaim[] {
  const ids = (...types: string[]) =>
    new Set(events.filter(e => types.includes(e.eventType)).map(e => e.details.claimId));
  const settled = ids(REFUND_EXECUTED_EVENT, REFUND_RELEASED_EVENT, REFUND_ABSORBED_EVENT);
  const reconciled = ids(REFUND_RECONCILED_EVENT);
  const timedOut = ids(REFUND_INDETERMINATE_EVENT);
  return events
    .filter(e => e.eventType === REFUND_CLAIM_EVENT && !settled.has(e.details.claimId))
    .map(e => ({
      claimId: e.details.claimId as string,
      amount: e.details.amount as number,
      createdAt: e.createdAt,
      reconciled: reconciled.has(e.details.claimId),
    }))
    .filter(
      c => c.reconciled || timedOut.has(c.claimId) || now - c.createdAt > IN_FLIGHT_CLAIM_WINDOW_MS
    )
    .sort((a, b) => a.createdAt - b.createdAt);
}

/** Every piastre counted on the payment is a claim of ours that is neither released nor answered (an answer files its refund id). */
function countedByOpenClaims(
  events: readonly { eventType: string; details: Record<string, unknown> }[],
  refundedAmount: number
): boolean {
  const closed = new Set(
    events
      .filter(e => e.eventType === REFUND_RELEASED_EVENT || e.eventType === REFUND_EXECUTED_EVENT)
      .map(e => e.details.claimId)
  );
  const open = events
    .filter(e => e.eventType === REFUND_CLAIM_EVENT && !closed.has(e.details.claimId))
    .reduce((sum, e) => sum + (e.details.amount as number), 0);
  return open === refundedAmount;
}

/** Another payment of the order still holds the customer's money: refunding this one does not refund the order. */
const otherPaymentHolds = (db: SyncSql, storeId: string, p: PaymentRow): boolean =>
  db.all(
    `SELECT 1 AS x FROM payments p JOIN orders o ON o.id = p.order_id
      WHERE o.store_id = ? AND p.order_id = ? AND p.id <> ?
        AND p.status IN ('completed', 'partially_refunded') AND p.amount > p.refunded_amount LIMIT 1`,
    [storeId, p.order_id, p.id]
  ).length > 0;
/** Providers whose delivery leaves a money-deciding field unsigned: confirmed server-to-server before anything is applied. */
export const CONFIRM_BEFORE_APPLY: ReadonlySet<string> = new Set(['kashier']);

export const PAYMENT_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS payment_event_log (
     provider TEXT NOT NULL, event_id TEXT NOT NULL, payment_id TEXT, outcome TEXT NOT NULL, applied_at INTEGER NOT NULL,
     PRIMARY KEY (provider, event_id)) WITHOUT ROWID`,
  // one refund claim, one of absorbed / released (the Postgres twin is payment_events_claim_single_outcome_key)
  `CREATE UNIQUE INDEX IF NOT EXISTS payment_events_claim_single_outcome_key ON payment_events (json_extract(details, '$.claimId'))
     WHERE event_type IN ('refund_webhook_absorbed', 'refund_failed')`,
];
export function ensurePaymentSchema(db: SyncSql): void {
  db.transactionSync(() => {
    for (const s of PAYMENT_STATEMENTS) db.run(s, []);
  });
}

const err = (code: string, message: string, status = 409, meta?: Record<string, unknown>) =>
  new MoneyError(code, message, status, meta);
const need = (v: unknown, name: string): string => {
  if (typeof v !== 'string' || v.length < 1 || v.length > 200)
    throw err('BAD_ID', `${name} is required`, 400);
  return v;
};
const isInt = (n: unknown, min = 0): n is number =>
  typeof n === 'number' && Number.isSafeInteger(n) && n >= min;
const parse = (v: unknown): Record<string, unknown> => {
  try {
    const o = typeof v === 'string' ? JSON.parse(v) : v;
    return o && typeof o === 'object' && !Array.isArray(o) ? (o as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

export interface PaymentRow {
  id: string;
  order_id: string;
  provider: string;
  status: string;
  amount: number;
  currency: string;
  refund_id: string | null;
  refunded_amount: number;
  metadata: string | null;
}
interface OrderRow {
  id: string;
  status: string;
  payment_status: string;
  total: number;
  wallet_amount: number;
  order_number: string;
  payment_confirmation_expires_at: number | null;
}
function loadPayment(db: SyncSql, storeId: string, paymentId: string): PaymentRow {
  const p = db.all(
    `SELECT p.id, p.order_id, p.provider, p.status, p.amount, p.currency, p.refund_id, p.refunded_amount, p.metadata
       FROM payments p JOIN orders o ON o.id = p.order_id WHERE p.id = ? AND o.store_id = ?`,
    [paymentId, storeId]
  )[0];
  if (!p) throw err('PAYMENT_NOT_FOUND', 'payment not found', 404);
  return p as unknown as PaymentRow;
}
function loadOrder(db: SyncSql, storeId: string, orderId: string): OrderRow {
  const o = db.all(
    'SELECT id, status, payment_status, total, wallet_amount, order_number, payment_confirmation_expires_at FROM orders WHERE id = ? AND store_id = ? AND deleted_at IS NULL',
    [orderId, storeId]
  )[0];
  if (!o) throw err('ORDER_NOT_FOUND', 'order not found', 404);
  return o as unknown as OrderRow;
}
export function addPaymentEvent(
  db: SyncSql,
  a: {
    storeId: string;
    paymentId: string;
    orderId: string;
    eventType: string;
    from?: string | null;
    to?: string | null;
    provider?: string | null;
    payload?: unknown;
    details?: Record<string, unknown>;
    userId?: string | null;
    now: number;
  }
): void {
  db.run(
    `INSERT INTO payment_events (id, payment_id, store_id, order_id, event_type, from_status, to_status, provider, provider_payload, details, triggered_by_user_id, occurred_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      crypto.randomUUID(),
      a.paymentId,
      a.storeId,
      a.orderId,
      a.eventType,
      a.from ?? null,
      a.to ?? null,
      a.provider ?? null,
      a.payload === undefined ? null : JSON.stringify(a.payload),
      JSON.stringify(a.details ?? {}),
      a.userId ?? null,
      a.now,
      a.now,
    ]
  );
}
export function addOrderEvent(
  db: SyncSql,
  storeId: string,
  orderId: string,
  from: string | null,
  to: string,
  meta: Record<string, unknown>,
  now: number,
  actor: string | null = null
): void {
  db.run(
    'INSERT INTO order_events (id, store_id, order_id, from_status, to_status, actor_id, metadata, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [crypto.randomUUID(), storeId, orderId, from, to, actor, JSON.stringify(meta), now]
  );
}
/** Entity index (task 3.5): queue the id -> store row for D1 in the SAME section as the entity (drained by `drainEntityIndexOutbox`). */
export function indexEntity(
  db: SyncSql,
  storeId: string,
  kind: 'order' | 'payment' | 'refund' | 'webhook',
  id: string,
  now: number
): void {
  db.run(
    "INSERT INTO d1_outbox (kind, payload, next_attempt_at, created_at) VALUES ('entity_index', ?, ?, ?)",
    [JSON.stringify({ kind, id, storeId }), now, now]
  );
}
const assertTransition = (from: string, to: string): void => {
  if (from === to) return;
  if (!ORDER_STATUS_TRANSITIONS[from]?.includes(to))
    throw err('INVALID_STATUS_TRANSITION', `Cannot transition from ${from} to ${to}`, 400);
};

export interface Alert {
  kind: string;
  paymentId: string;
  orderId: string;
  body: string;
  context?: Record<string, unknown>;
}

// ---- payment rows --------------------------------------------------------------------------------------------------

/** The JSON a caller may store on a payment row: a plain object, bounded (it is shown back, never interpreted). */
function paymentMetadata(v: unknown): string {
  if (v === undefined || v === null) return '{}';
  if (typeof v !== 'object' || Array.isArray(v))
    throw err('PAYMENT_METADATA_INVALID', 'metadata must be an object', 400);
  const json = JSON.stringify(v);
  if (json.length > 4096) throw err('PAYMENT_METADATA_INVALID', 'metadata is too large', 400);
  return json;
}

/**
 * The payment row of an order (PaymentService.recordCreatedPayment, and the COD branch of POST /payments/create). The amount
 * is the amount DUE: the order total less the customer-wallet part paid at checkout (the Postgres callers all charge
 * `order.total - order.walletAmount`). A COD payment is created at most once while one is open: an open (`cod_pending` /
 * `completed`...) COD row of the order is returned instead, in the same section, so a double-click cannot mint two.
 */
export function createPayment(
  db: SyncSql,
  a: {
    storeId: string;
    orderId: string;
    provider: string;
    method?: string | null;
    amount: number;
    currency?: string;
    transactionId?: string | null;
    invoiceId?: string | null;
    paymentUrl?: string | null;
    metadata?: unknown;
    paymentId?: string;
    now?: number;
  }
): { paymentId: string; replayed?: boolean } {
  need(a.storeId, 'storeId');
  need(a.orderId, 'orderId');
  need(a.provider, 'provider');
  const now = a.now ?? Date.now();
  const metadata = paymentMetadata(a.metadata);
  return db.transactionSync(() => {
    const o = loadOrder(db, a.storeId, a.orderId);
    const due = o.total - (o.wallet_amount ?? 0);
    if (!isInt(a.amount, 1) || a.amount !== due)
      throw err(
        'PAYMENT_AMOUNT_MISMATCH',
        'payment amount must equal the amount due on the order',
        409,
        {
          total: o.total,
          due,
        }
      );
    if (a.provider === 'cod') {
      const open = db.all(
        "SELECT id FROM payments WHERE order_id = ? AND provider = 'cod' AND status NOT IN ('failed', 'cancelled', 'expired') ORDER BY created_at DESC LIMIT 1",
        [o.id]
      )[0];
      if (open) return { paymentId: open.id as string, replayed: true };
    }
    // COD-SWITCH-1216: cash is now how this order is paid, so an online attempt that FAILED or was declined can no longer be paid
    // through its old link: it is closed in the same section as the cash row (the provider is not asked; a capture that still
    // arrives is recorded and alerted, see applyPaymentWebhook). Open (pending / processing) rows are left to the callers' refusals.
    if (a.provider === 'cod')
      for (const old of db.all(
        "SELECT id, metadata FROM payments WHERE order_id = ? AND provider <> 'cod' AND status = 'failed'",
        [o.id]
      )) {
        let m: Record<string, unknown> = {};
        try {
          m = JSON.parse((old.metadata as string) || '{}') as Record<string, unknown>;
        } catch {
          m = {};
        }
        db.run('UPDATE payments SET status = ?, metadata = ?, updated_at = ? WHERE id = ?', [
          'cancelled',
          JSON.stringify({ ...m, cancelReason: 'switched_to_cash' }),
          now,
          old.id,
        ]);
        addPaymentEvent(db, {
          storeId: a.storeId,
          paymentId: old.id as string,
          orderId: o.id,
          eventType: 'status_change',
          from: 'failed',
          to: 'cancelled',
          details: { reason: 'switched_to_cash' },
          now,
        });
      }
    const id = a.paymentId ?? crypto.randomUUID();
    const status = a.provider === 'cod' ? 'cod_pending' : 'pending';
    db.run(
      `INSERT INTO payments (id, order_id, provider, method, status, amount, currency, transaction_id, invoice_id, payment_url, metadata, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        o.id,
        a.provider,
        a.method ?? null,
        status,
        a.amount,
        a.currency ?? 'EGP',
        a.transactionId ?? null,
        a.invoiceId ?? null,
        a.paymentUrl ?? null,
        metadata,
        now,
        now,
      ]
    );
    addPaymentEvent(db, {
      storeId: a.storeId,
      paymentId: id,
      orderId: o.id,
      eventType: 'created',
      to: status,
      provider: a.provider,
      now,
    });
    indexEntity(db, a.storeId, 'payment', id, now);
    for (const ref of [a.transactionId, a.invoiceId])
      if (ref) indexEntity(db, a.storeId, 'webhook', `${a.provider}:${ref}`, now);
    return { paymentId: id };
  });
}

/**
 * InstapayService.initiate on the DO (POST /payments/create, provider instapay): put a freshly created `pending`, unpaid
 * order on hold for a transfer and write its pending InstaPay payment, ONE section. A replay while the order is already
 * awaiting returns the SAME payment (`created: false`) and writes nothing. Same refusals as the Postgres path.
 */
export function initiateInstapay(
  db: SyncSql,
  a: {
    storeId: string;
    orderId: string;
    expiresAt: number;
    providerRef: string | null;
    metadata: unknown;
    actorUserId: string | null;
    now?: number;
  }
): {
  created: boolean;
  paymentId: string;
  amountMinor: number;
  metadata: Record<string, unknown>;
  expiresAt: number;
} {
  need(a.storeId, 'storeId');
  need(a.orderId, 'orderId');
  if (!isInt(a.expiresAt, 1)) throw err('INVALID_ARGS', 'expiresAt is required', 400);
  const now = a.now ?? Date.now();
  const metadata = paymentMetadata(a.metadata);
  return db.transactionSync(() => {
    const o = loadOrder(db, a.storeId, a.orderId);
    if (o.status === AWAITING_PAYMENT_CONFIRMATION) {
      const existing = db.all(
        "SELECT id, amount, metadata FROM payments WHERE order_id = ? AND provider = 'instapay' AND status = 'pending' ORDER BY created_at DESC LIMIT 1",
        [o.id]
      )[0];
      if (existing)
        return {
          created: false,
          paymentId: existing.id as string,
          amountMinor: existing.amount as number,
          metadata: parse(existing.metadata),
          expiresAt: o.payment_confirmation_expires_at ?? a.expiresAt,
        };
    }
    if (o.status !== 'pending' || o.payment_status !== 'unpaid')
      throw err('ORDER_NOT_PAYABLE', 'This order can no longer be paid by InstaPay');
    const amountMinor = o.total - (o.wallet_amount ?? 0);
    if (amountMinor <= 0) throw err('ORDER_ALREADY_PAID', 'Nothing is due on this order');
    const claimed = db.run(
      "UPDATE orders SET status = ?, payment_confirmation_expires_at = ?, updated_at = ? WHERE id = ? AND store_id = ? AND status = 'pending' AND payment_status = 'unpaid'",
      [AWAITING_PAYMENT_CONFIRMATION, a.expiresAt, now, o.id, a.storeId]
    );
    if (claimed.changes < 1)
      throw err('ORDER_NOT_PAYABLE', 'This order can no longer be paid by InstaPay');
    const id = crypto.randomUUID();
    db.run(
      `INSERT INTO payments (id, order_id, provider, method, status, amount, currency, transaction_id, metadata, created_at, updated_at)
       VALUES (?, ?, 'instapay', 'instapay', 'pending', ?, (SELECT currency FROM orders WHERE id = ?), ?, ?, ?, ?)`,
      [id, o.id, amountMinor, o.id, a.providerRef, metadata, now, now]
    );
    addOrderEvent(
      db,
      a.storeId,
      o.id,
      'pending',
      AWAITING_PAYMENT_CONFIRMATION,
      { via: 'instapay_initiate', expiresAt: new Date(a.expiresAt).toISOString() },
      now,
      a.actorUserId
    );
    addPaymentEvent(db, {
      storeId: a.storeId,
      paymentId: id,
      orderId: o.id,
      eventType: 'created',
      to: 'pending',
      provider: 'instapay',
      userId: a.actorUserId,
      details: { amount: amountMinor, expiresAt: new Date(a.expiresAt).toISOString() },
      now,
    });
    indexEntity(db, a.storeId, 'payment', id, now);
    return {
      created: true,
      paymentId: id,
      amountMinor,
      metadata: parse(metadata),
      expiresAt: a.expiresAt,
    };
  });
}

/** Find the payment a webhook is about: by payment id, else by the provider's transaction or invoice reference. */
export function findPaymentByRef(
  db: SyncSql,
  storeId: string,
  provider: string,
  ref: string
): PaymentRow | null {
  const p = db.all(
    `SELECT p.id, p.order_id, p.provider, p.status, p.amount, p.currency, p.refund_id, p.refunded_amount, p.metadata
       FROM payments p JOIN orders o ON o.id = p.order_id
      WHERE o.store_id = ? AND p.provider = ? AND (p.transaction_id = ? OR p.invoice_id = ? OR p.id = ?)
      ORDER BY p.created_at DESC LIMIT 1`,
    [storeId, provider, ref, ref, ref]
  )[0];
  return (p as unknown as PaymentRow) ?? null;
}

// ---- in-band refund: claim BEFORE the provider call, outcome AFTER ---------------------------------------------------

export interface RefundClaim {
  claimId: string;
  paymentId: string;
  orderId: string;
  amount: number;
  isFullRefund: boolean;
  /** a full refund that is not item-level reverses the ORDER, unless another payment still holds money when it completes */
  flipsOrder: boolean;
  priorStatus: string;
  claimedStatus: 'refunded' | 'partially_refunded';
  refundKey: string | null;
}

/**
 * Step 1 (sync, committed before any provider call): claim `amount` of the payment's refundable balance. Refuses a
 * payment that is not refundable, an amount above the remaining balance, an order state the refund cannot reverse, and a
 * `refundKey` that already has an outstanding claim (a retry after a timeout must not pay twice).
 */
export function beginRefund(
  db: SyncSql,
  a: {
    storeId: string;
    paymentId: string;
    amount?: number;
    refundKey?: string;
    /** the client request attempt (its Idempotency-Key, #628): an open claim under it refuses a second one */
    attemptKey?: string;
    reason?: string;
    itemLevel?: boolean;
    claimId?: string;
    now?: number;
  }
): RefundClaim {
  need(a.storeId, 'storeId');
  need(a.paymentId, 'paymentId');
  const now = a.now ?? Date.now();
  return db.transactionSync(() => {
    const p = loadPayment(db, a.storeId, a.paymentId);
    if (p.status !== 'completed' && p.status !== 'partially_refunded')
      throw err(
        'INVALID_STATE',
        'Payment is not refundable or a refund is already in progress',
        400
      );
    const remaining = p.amount - p.refunded_amount;
    if (remaining <= 0)
      throw err('PAYMENT_FULLY_REFUNDED', 'Payment is already fully refunded', 400);
    if (a.amount !== undefined && (!isInt(a.amount, 1) || a.amount > remaining))
      throw err(
        'REFUND_EXCEEDS_REMAINING',
        'Refund amount exceeds the un-refunded balance of this payment.',
        400
      );
    // #624: the order's ONE refundable balance (store credit, InstaPay, cash returns, other payments) caps this leg too
    const orderLeft = refundableBalance(db, a.storeId, p.order_id).refundable;
    const cap = Math.min(remaining, orderLeft);
    if (cap <= 0 || (a.amount !== undefined && a.amount > cap))
      throw err(
        'REFUND_EXCEEDS_REMAINING',
        'Refund amount exceeds what is left to refund on this order: earlier refunds (store credit, InstaPay or a cash return) already cover part of it.',
        400,
        { remaining: Math.max(0, cap) }
      );
    // an earlier refund without proof may still be on its way: it limits what we send, on this payment and on the order. `isFull` keeps
    // comparing with the true remainder, so sending all that is available does not mark the payment or the order refunded
    const available = Math.min(
      remaining - heldBack(db, a.storeId, p.order_id, p.id),
      orderLeft - heldBack(db, a.storeId, p.order_id)
    );
    const amount = a.amount ?? available;
    const isFull = amount >= remaining;
    const flipsOrder = isFull && !a.itemLevel;
    const o = loadOrder(db, a.storeId, p.order_id);
    if (flipsOrder && !otherPaymentHolds(db, a.storeId, p)) assertTransition(o.status, 'refunded');
    const claimId = a.claimId ?? crypto.randomUUID();
    // A retry must not pay twice: an OPEN claim (sent or indeterminate; a provider refusal releases it) under the same
    // business key or the same client attempt refuses a second one. The attempt key is checked across the ORDER's payments.
    for (const [field, value] of [
      ['refundKey', a.refundKey],
      ['attemptKey', a.attemptKey],
    ] as const) {
      if (!value) continue;
      const rows = db.all(
        `SELECT payment_id, json_extract(details, '$.claimId') AS cid FROM payment_events
          WHERE store_id = ? AND order_id = ? AND event_type = ? AND json_extract(details, '$.${field}') = ?`,
        [a.storeId, p.order_id, REFUND_CLAIM_EVENT, value]
      );
      const released = new Set(
        [...new Set(rows.map(r => r.payment_id as string))].flatMap(pid => [
          ...releasedClaims(db, pid),
        ])
      );
      if (rows.some(r => !released.has(r.cid as string)))
        throw err(
          'REFUND_ALREADY_ISSUED',
          'A refund for this was already sent to the payment provider and may have gone through. Check the provider dashboard before refunding again.',
          409,
          { [field]: value }
        );
    }
    if (amount > available || available <= 0) throw refundHeld(cap - available, available);
    const claimedStatus = isFull ? 'refunded' : 'partially_refunded';
    const cas = db.run(
      "UPDATE payments SET status = ?1, refunded_amount = ?2, updated_at = ?3 WHERE id = ?4 AND status IN ('completed', 'partially_refunded') AND refunded_amount = ?5",
      [claimedStatus, p.refunded_amount + amount, now, p.id, p.refunded_amount]
    );
    if (cas.changes < 1)
      throw err(
        'INVALID_STATE',
        'Payment is not refundable or a refund is already in progress',
        400
      );
    addPaymentEvent(db, {
      storeId: a.storeId,
      paymentId: p.id,
      orderId: p.order_id,
      eventType: REFUND_CLAIM_EVENT,
      from: p.status,
      to: claimedStatus,
      provider: p.provider,
      details: {
        claimId,
        amount,
        refundKey: a.refundKey ?? null,
        attemptKey: a.attemptKey ?? null,
        reason: a.reason ?? null,
        flipsOrder,
        isFullRefund: isFull,
        priorStatus: p.status,
      },
      now,
    });
    return {
      claimId,
      paymentId: p.id,
      orderId: p.order_id,
      amount,
      isFullRefund: isFull,
      flipsOrder,
      priorStatus: p.status,
      claimedStatus,
      refundKey: a.refundKey ?? null,
    };
  });
}
/** Claim ids that have a RELEASED event (the provider refused: nothing went out). */
function releasedClaims(db: SyncSql, paymentId: string): Set<string> {
  return new Set(
    db
      .all(
        `SELECT json_extract(details, '$.claimId') AS cid FROM payment_events WHERE payment_id = ? AND event_type = ?`,
        [paymentId, REFUND_RELEASED_EVENT]
      )
      .map(r => r.cid as string)
  );
}

/**
 * Step 3a (sync): the provider answered. Record its id and the `refund_completed` event in ONE section and, for a refund
 * that reverses the order, flip the order. A partial refund no item-level flow books is booked here for exactly this
 * amount, keyed on the provider's refund id (so its later settle webhook books nothing more).
 */
export function completeRefund(
  db: SyncSql,
  a: {
    storeId: string;
    claimId: string;
    refundId: string;
    providerStatus?: string;
    reason?: string;
    now?: number;
  }
): { orderStatus: string; booked: boolean; review: boolean; flipped: boolean } {
  need(a.refundId, 'refundId');
  const now = a.now ?? Date.now();
  return db.transactionSync(() => {
    const claim = findClaim(db, a.storeId, a.claimId);
    const p = loadPayment(db, a.storeId, claim.paymentId);
    const done = db.all(
      "SELECT 1 AS x FROM payment_events WHERE payment_id = ? AND event_type = ? AND json_extract(details, '$.claimId') = ?",
      [p.id, REFUND_EXECUTED_EVENT, a.claimId]
    )[0];
    const flipped = claim.flipsOrder && !otherPaymentHolds(db, a.storeId, p);
    if (done)
      return {
        orderStatus: loadOrder(db, a.storeId, p.order_id).status,
        booked: false,
        review: false,
        flipped,
      }; // replay
    // a settle webhook already ABSORBED this claim under a different refund id than the provider just answered with: two
    // refunds may have been reconciled as one. Nothing is overwritten; a human reviews it.
    const absorbedAs = db.all(
      "SELECT json_extract(details, '$.refundId') AS rid FROM payment_events WHERE payment_id = ? AND event_type = ? AND json_extract(details, '$.claimId') = ?",
      [p.id, REFUND_ABSORBED_EVENT, a.claimId]
    )[0]?.rid as string | undefined;
    // the answered id was already FILED under another claim (a webhook with this id was absorbed by a same-amount sibling):
    // close this claim on that evidence so it cannot hold later Kashier refunds forever. A sibling without an answer of its own
    // was matched by its amount only and the provider now says whose refund it is: the confirmation moves here (`movedFrom`)
    // and the sibling waits for its own again, so that one is matched and not added on top.
    if (
      !absorbedAs &&
      readAccountedRefundEventIds(parse(p.metadata)).includes(a.refundId) &&
      db.run(
        `UPDATE payment_events SET details = json_set(details, '$.movedFrom', json_extract(details, '$.claimId'),
                '$.claimId', ?1, '$.via', 'id_match_reassigned')
          WHERE payment_id = ?2 AND json_extract(details, '$.refundId') = ?3 AND json_extract(details, '$.claimId') <> ?1
            AND ((event_type = ?4 AND json_extract(details, '$.via') IS NULL)
              OR (event_type = ?5 AND json_extract(details, '$.via') = ?6))
            AND NOT EXISTS (SELECT 1 FROM payment_events x WHERE x.payment_id = ?2 AND x.event_type = ?5
                 AND json_extract(x.details, '$.via') IS NULL
                 AND json_extract(x.details, '$.claimId') = json_extract(payment_events.details, '$.claimId'))`,
        [
          a.claimId,
          p.id,
          a.refundId,
          REFUND_ABSORBED_EVENT,
          REFUND_EXECUTED_EVENT,
          VIA_CONFIRMATION,
        ]
      ).changes === 0
    )
      addPaymentEvent(db, {
        storeId: a.storeId,
        paymentId: p.id,
        orderId: p.order_id,
        eventType: REFUND_ABSORBED_EVENT,
        provider: p.provider,
        details: { claimId: a.claimId, refundId: a.refundId, via: 'id_match_reassigned' },
        now,
      });
    const review = !!absorbedAs && absorbedAs !== a.refundId;
    if (review)
      addPaymentEvent(db, {
        storeId: a.storeId,
        paymentId: p.id,
        orderId: p.order_id,
        eventType: REFUND_REVIEW_EVENT,
        provider: p.provider,
        details: {
          claimId: a.claimId,
          reason: 'absorbed_under_a_different_refund_id',
          absorbedRefundId: absorbedAs,
          answeredRefundId: a.refundId,
        },
        now,
      });
    const meta = parse(p.metadata);
    const status = a.providerStatus ?? 'completed';
    const next = {
      ...meta,
      refundId: a.refundId,
      [REFUND_EVENT_IDS_KEY]: appendRefundEventId(meta, a.refundId),
      [REFUND_STATUS_BY_ID_KEY]: recordRefundStatus(meta, a.refundId, status),
      refundStatus: status,
      refundReason: a.reason ?? claim.reason ?? null,
      refundedAt: new Date(now).toISOString(),
    };
    db.run('UPDATE payments SET refund_id = ?, metadata = ?, updated_at = ? WHERE id = ?', [
      a.refundId,
      JSON.stringify(next),
      now,
      p.id,
    ]);
    if (flipped) {
      const o = loadOrder(db, a.storeId, p.order_id);
      assertTransition(o.status, 'refunded');
      db.run(
        "UPDATE orders SET status = 'refunded', payment_status = 'refunded', updated_at = ? WHERE id = ? AND store_id = ?",
        [now, o.id, a.storeId]
      );
      addOrderEvent(
        db,
        a.storeId,
        o.id,
        o.status,
        'refunded',
        { via: 'provider_refund', refundId: a.refundId },
        now
      );
      // The whole-order reversal (stock, coupon, loyalty, wallet, backorders) is part of THIS section (Opus I4, Ruling
      // CF-OPUS-4): the provider's refund is an external fact, so a failure here rolls back the executed marker too and the
      // caller's retry of `refundComplete` re-runs both, instead of leaving a refunded payment with an unreversed order.
      refundOrder(db, { storeId: a.storeId, orderId: o.id, external: true, now });
    }
    addPaymentEvent(db, {
      storeId: a.storeId,
      paymentId: p.id,
      orderId: p.order_id,
      eventType: REFUND_EXECUTED_EVENT,
      to: claim.claimedStatus,
      provider: p.provider,
      details: { claimId: a.claimId, refundId: a.refundId, providerStatus: status },
      now,
    });
    indexEntity(db, a.storeId, 'refund', `${p.provider}:${a.refundId}`, now);
    let booked = false;
    if (!flipped && !claim.refundKey) {
      refundOrder(db, {
        storeId: a.storeId,
        orderId: p.order_id,
        amount: claim.amount,
        refundKey: a.refundId,
        external: true,
        now,
      });
      booked = true;
    }
    return { orderStatus: loadOrder(db, a.storeId, p.order_id).status, booked, review, flipped };
  });
}

interface ClaimInfo {
  paymentId: string;
  amount: number;
  flipsOrder: boolean;
  claimedStatus: string;
  refundKey: string | null;
  reason: string | null;
}
function findClaim(db: SyncSql, storeId: string, claimId: string): ClaimInfo {
  const r = db.all(
    `SELECT payment_id, details FROM payment_events WHERE store_id = ? AND event_type = ? AND json_extract(details, '$.claimId') = ?`,
    [storeId, REFUND_CLAIM_EVENT, claimId]
  )[0];
  if (!r) throw err('CLAIM_NOT_FOUND', 'refund claim not found', 404);
  const d = parse(r.details);
  return {
    paymentId: r.payment_id as string,
    amount: d.amount as number,
    flipsOrder: d.flipsOrder === true,
    claimedStatus: (d.isFullRefund ? 'refunded' : 'partially_refunded') as string,
    refundKey: (d.refundKey as string | null) ?? null,
    reason: (d.reason as string | null) ?? null,
  };
}

/**
 * Step 3b (sync): the provider REFUSED (nothing was sent): give the claimed amount back. A claim that a settle webhook
 * already absorbed is NOT released (the gateway says money left): it is marked for review instead.
 */
export function releaseRefund(
  db: SyncSql,
  a: { storeId: string; claimId: string; reason: string; error?: string; now?: number }
): { released: boolean; review: boolean } {
  const now = a.now ?? Date.now();
  return db.transactionSync(() => {
    const claim = findClaim(db, a.storeId, a.claimId);
    const p = loadPayment(db, a.storeId, claim.paymentId);
    const absorbed = db.all(
      "SELECT 1 AS x FROM payment_events WHERE payment_id = ? AND event_type = ? AND json_extract(details, '$.claimId') = ?",
      [p.id, REFUND_ABSORBED_EVENT, a.claimId]
    )[0];
    // the merchant already recorded it as seen at the provider: the claim stands, and a person settles the disagreement
    const byHand = db.all(
      "SELECT 1 AS x FROM payment_events WHERE payment_id = ? AND event_type = ? AND json_extract(details, '$.claimId') = ? AND json_extract(details, '$.seenAtProvider') = 1",
      [p.id, REFUND_RECONCILED_EVENT, a.claimId]
    )[0];
    if (absorbed || byHand) {
      addPaymentEvent(db, {
        storeId: a.storeId,
        paymentId: p.id,
        orderId: p.order_id,
        eventType: REFUND_REVIEW_EVENT,
        provider: p.provider,
        details: {
          claimId: a.claimId,
          reason: byHand
            ? 'failed_after_recorded_by_hand'
            : 'claim_released_after_webhook_reported_it_completed',
          error: a.error ?? null,
        },
        now,
      });
      if (byHand) queueMoneyAlert(failedAfterRecorded(p.order_id, claim.amount));
      return { released: false, review: true };
    }
    if (releasedClaims(db, p.id).has(a.claimId)) return { released: false, review: false }; // replay
    if (p.refunded_amount < claim.amount)
      throw err('CLAIM_NOT_ON_PAYMENT', 'refund claim no longer on the payment row', 409);
    const left = p.refunded_amount - claim.amount;
    const status =
      left <= 0
        ? (claimPrior(db, p.id, a.claimId) ?? p.status)
        : left >= p.amount
          ? 'refunded'
          : 'partially_refunded';
    db.run('UPDATE payments SET refunded_amount = ?, status = ?, updated_at = ? WHERE id = ?', [
      left,
      status,
      now,
      p.id,
    ]);
    // nothing went out: a delivery fee held for this attempt is refundable again, however late the release comes
    db.run(
      `UPDATE order_events SET metadata = json_remove(json_set(metadata, '$.shipping', 0), '$.claimedItems')
        WHERE store_id = ? AND order_id = ? AND to_status = ? AND json_extract(metadata, '$.attemptKey') =
              (SELECT json_extract(details, '$.attemptKey') FROM payment_events
                WHERE payment_id = ? AND event_type = ? AND json_extract(details, '$.claimId') = ?)`,
      [a.storeId, p.order_id, REFUND_FEE_HELD_MARKER, p.id, REFUND_CLAIM_EVENT, a.claimId]
    );
    addPaymentEvent(db, {
      storeId: a.storeId,
      paymentId: p.id,
      orderId: p.order_id,
      eventType: REFUND_RELEASED_EVENT,
      from: claim.claimedStatus,
      to: status,
      provider: p.provider,
      details: { claimId: a.claimId, reason: a.reason, error: a.error ?? null },
      now,
    });
    return { released: true, review: false };
  });
}
/** The provider says a refund did not go out after the merchant recorded that it did: nothing is undone, a person checks. */
const failedAfterRecorded = (orderId: string, amount: number) => ({
  kind: 'refund_failed_after_recorded',
  orderId,
  body: `A refund of ${amount} piastres was recorded by hand as paid, and the payment company now says it failed. Check in the provider dashboard before paying again.`,
  context: { severity: 'P1' },
});
const claimPrior = (db: SyncSql, paymentId: string, claimId: string): string | null =>
  (db.all(
    "SELECT json_extract(details, '$.priorStatus') AS s FROM payment_events WHERE payment_id = ? AND event_type = ? AND json_extract(details, '$.claimId') = ?",
    [paymentId, REFUND_CLAIM_EVENT, claimId]
  )[0]?.s as string | undefined) ?? null;

/** A refund the provider confirmed without answering our call, booked on the order: the Worker sends its document and entry. */
interface LateRefund {
  claimId: string;
  refundId: string;
  amount: number;
}

/**
 * The provider's confirmation stands in for the answer that never came: the same `refund_completed` event and, for a refund that
 * no return owns and that did not reverse the order, the same booking as `completeRefund`, under the same key (the refund id).
 * Null when there is nothing for the Worker to send.
 */
function completeFromConfirmation(
  db: SyncSql,
  storeId: string,
  p: PaymentRow,
  late: LateRefund,
  now: number
): LateRefund | null {
  const claim = findClaim(db, storeId, late.claimId);
  // A return owns this refund and its completion failed with the call, so it stays open until a person records it.
  const returnOpen =
    !!claim.refundKey &&
    !db.all(
      `SELECT 1 FROM payment_events WHERE payment_id = ? AND event_type = ? AND json_extract(details, '$.claimId') = ?`,
      [p.id, REFUND_RECONCILED_EVENT, late.claimId]
    )[0];
  addPaymentEvent(db, {
    storeId,
    paymentId: p.id,
    orderId: p.order_id,
    eventType: REFUND_EXECUTED_EVENT,
    to: claim.claimedStatus,
    provider: p.provider,
    // `returnOpen` keeps the stuck-claim sweep reminding until the return is recorded: one alert can be lost.
    // No `refundKey` here: with one, recording the return would read this event as the outcome and write no `refund_reconciled`.
    details: {
      ...late,
      providerStatus: 'completed',
      via: VIA_CONFIRMATION,
      ...(returnOpen ? { returnOpen } : {}),
    },
    now,
  });
  const order = loadOrder(db, storeId, p.order_id);
  if (claim.refundKey) {
    // Whether the confirmation reversed the whole order or (for some lines) booked nothing. Silent only when already recorded.
    if (returnOpen)
      queueMoneyAlert({
        kind: 'return_refund_not_recorded',
        orderId: p.order_id,
        body: `Order ${order.order_number}: the provider confirmed refund ${late.refundId} of ${late.amount} piastres for a return that is still open. ${order.status === 'refunded' ? 'The order already reads refunded.' : 'No receipt or books entry exists for it.'} Complete the return with "Already refunded, record only". Do not refund it again.`,
        context: { refundKey: claim.refundKey },
      });
    return null;
  }
  // an order already reversed has nothing left to book: booking it again would issue a second receipt and entry
  if (order.status === 'refunded') return null;
  try {
    refundOrder(db, {
      storeId,
      orderId: p.order_id,
      amount: late.amount,
      refundKey: late.refundId,
      external: true,
      now,
    });
  } catch (e) {
    if (!(e instanceof MoneyError)) throw e;
    // the provider's fact stays recorded on the payment; only its booking on the order is left to a person
    queueMoneyAlert({
      kind: 'partial_not_booked',
      orderId: p.order_id,
      body: `Refund ${late.refundId} of ${late.amount} piastres was confirmed by the provider but could not be booked on the order (${e.code}). Book it by hand.`,
    });
    return null;
  }
  return late;
}

/**
 * Step 3c (sync): the provider gave no clear answer (timeout / 5xx): the claim STANDS (it may have gone out) and is flagged. When
 * its confirmation already arrived, the outcome is known and the refund is completed here instead.
 */
export function markRefundIndeterminate(
  db: SyncSql,
  a: { storeId: string; claimId: string; error: string; now?: number }
): LateRefund | null {
  const now = a.now ?? Date.now();
  return db.transactionSync(() => {
    const claim = findClaim(db, a.storeId, a.claimId);
    const p = loadPayment(db, a.storeId, claim.paymentId);
    const known = db.all(
      `SELECT event_type, json_extract(details, '$.refundId') AS rid FROM payment_events
        WHERE payment_id = ? AND event_type IN (?, ?) AND json_extract(details, '$.claimId') = ?`,
      [p.id, REFUND_EXECUTED_EVENT, REFUND_ABSORBED_EVENT, a.claimId]
    );
    if (known.some(e => e.event_type === REFUND_EXECUTED_EVENT)) return null; // replay
    if (known[0])
      return completeFromConfirmation(
        db,
        a.storeId,
        p,
        { claimId: a.claimId, refundId: known[0].rid as string, amount: claim.amount },
        now
      );
    addPaymentEvent(db, {
      storeId: a.storeId,
      paymentId: p.id,
      orderId: p.order_id,
      eventType: REFUND_INDETERMINATE_EVENT,
      provider: p.provider,
      details: { claimId: a.claimId, error: a.error },
      now,
    });
    return null;
  });
}

// ---- webhooks --------------------------------------------------------------------------------------------------------

export type WebhookPaymentStatus =
  | 'pending'
  | 'processing'
  | 'completed'
  | 'failed'
  | 'expired'
  | 'cancelled'
  | 'refunded';
export interface PaymentWebhookInput {
  storeId: string;
  provider: string;
  /** the provider's SIGNED event identity: the idempotency key */
  eventId: string;
  /** transaction / invoice / merchant reference the payment was created with, or the payment id */
  providerRef: string;
  kind: 'payment' | 'refund';
  event?: string;
  status?: WebhookPaymentStatus;
  amount?: number | null;
  currency?: string | null;
  paidAt?: number | null;
  paymentMethod?: string | null;
  refund?: {
    refundId: string;
    status: 'completed' | 'failed' | 'pending' | 'processing';
    amount?: number | null;
    refundReference?: string | null;
  };
  rawPayload?: unknown;
  /**
   * #625: a STATUS POLL whose answer carried no amount: `amount` is the amount the payment was created for, not one the
   * gateway stated. A `completed` with this flag confirms the order but marks the payment `amountUnverified` (metadata +
   * a timeline event) until a signed webhook states the amount; a later short one raises the P1 `amount_mismatch`.
   */
  amountUnverified?: boolean;
  /** A status poll started by a person (a staff Refresh): their id goes on the payment event, no customer data. */
  triggeredByUserId?: string | null;
  now?: number;
}
/** The gateway's own record of the transaction (confirm-before-apply). */
export interface ConfirmedTransaction {
  kind: 'payment' | 'authorize' | 'refund';
  status: 'SUCCESS' | 'FAILURE' | 'PENDING';
  operation?: string;
}
export interface ApplyDeps {
  /** server-to-server confirmation; MUST throw when the gateway does not answer clearly (nothing is applied then) */
  confirm?: (input: PaymentWebhookInput) => Promise<ConfirmedTransaction>;
}
export interface ApplyResult {
  outcome: 'applied' | 'replayed' | 'ignored' | 'held';
  paymentId: string;
  orderId: string;
  paymentStatus: string;
  orderStatus: string;
  alerts: Alert[];
  /** for the Worker, after the commit: 'order_paid' (fan-out), 'payment_failed' */
  postCommit: Array<'order_paid' | 'payment_failed' | 'order_reversed'>;
  /** a refund of ours without an answer that this event confirmed and booked */
  lateRefund?: LateRefund;
}

const foldStatus = (s: ConfirmedTransaction['status']): WebhookPaymentStatus =>
  s === 'SUCCESS' ? 'completed' : s === 'FAILURE' ? 'failed' : 'pending';

export async function applyPaymentEvent(
  db: SyncSql,
  input: PaymentWebhookInput,
  deps: ApplyDeps = {}
): Promise<ApplyResult> {
  need(input.storeId, 'storeId');
  need(input.provider, 'provider');
  need(input.eventId, 'eventId');
  need(input.providerRef, 'providerRef');
  // 1. cheap replay check and payment lookup (sync, no writes)
  const pre = db.all(
    'SELECT payment_id, outcome FROM payment_event_log WHERE provider = ? AND event_id = ?',
    [input.provider, input.eventId]
  )[0];
  const payment = findPaymentByRef(db, input.storeId, input.provider, input.providerRef);
  if (!payment) throw err('PAYMENT_NOT_FOUND', 'no payment for this reference in this store', 404);
  if (pre) return replayResult(db, input.storeId, payment);

  // 2. confirm-before-apply: external I/O OUTSIDE the section; fail closed
  let confirmed: ConfirmedTransaction | null = null;
  if (CONFIRM_BEFORE_APPLY.has(input.provider)) {
    if (!deps.confirm)
      throw err(
        'WEBHOOK_UNCONFIRMED',
        'this provider must be confirmed with the gateway before anything is applied',
        503
      );
    try {
      confirmed = await deps.confirm(input);
    } catch (e) {
      throw err(
        'WEBHOOK_UNCONFIRMED',
        `The gateway could not confirm this webhook; it was not applied and will be retried (${(e instanceof Error ? e.message : String(e)).slice(0, 200)})`,
        503
      );
    }
  }

  // 3. apply: ONE section
  return applyPaymentEventSync(db, input, confirmed);
}

/**
 * The apply half of `applyPaymentEvent`, synchronous: replay check, ONE section, no I/O. The `moneyOp` registry calls this
 * directly (the Worker does the gateway confirmation OUTSIDE the Durable Object and hands the answer in), so a provider in
 * CONFIRM_BEFORE_APPLY with no `confirmed` is refused (503, nothing written): fail closed, like the async wrapper.
 */
export function applyPaymentEventSync(
  db: SyncSql,
  input: PaymentWebhookInput,
  confirmed: ConfirmedTransaction | null
): ApplyResult {
  need(input.storeId, 'storeId');
  need(input.provider, 'provider');
  need(input.eventId, 'eventId');
  need(input.providerRef, 'providerRef');
  const payment = findPaymentByRef(db, input.storeId, input.provider, input.providerRef);
  if (!payment) throw err('PAYMENT_NOT_FOUND', 'no payment for this reference in this store', 404);
  if (CONFIRM_BEFORE_APPLY.has(input.provider) && !confirmed) {
    const seenAlready = db.all(
      'SELECT 1 AS x FROM payment_event_log WHERE provider = ? AND event_id = ?',
      [input.provider, input.eventId]
    )[0];
    if (seenAlready) return replayResult(db, input.storeId, payment);
    throw err(
      'WEBHOOK_UNCONFIRMED',
      'this provider must be confirmed with the gateway before anything is applied',
      503
    );
  }
  const now = input.now ?? Date.now();
  return db.transactionSync(() => {
    const seen = db.all(
      'SELECT 1 AS x FROM payment_event_log WHERE provider = ? AND event_id = ?',
      [input.provider, input.eventId]
    )[0];
    const p = loadPayment(db, input.storeId, payment.id);
    if (seen) return replayResult(db, input.storeId, p);
    const o = loadOrder(db, input.storeId, p.order_id);
    const alerts: Alert[] = [];
    const postCommit: ApplyResult['postCommit'] = [];
    const finish = (outcome: ApplyResult['outcome'], note: string): ApplyResult => {
      db.run(
        'INSERT INTO payment_event_log (provider, event_id, payment_id, outcome, applied_at) VALUES (?, ?, ?, ?, ?)',
        [input.provider, input.eventId, p.id, `${outcome}:${note}`.slice(0, 200), now]
      );
      const pp = loadPayment(db, input.storeId, p.id);
      return {
        outcome,
        paymentId: p.id,
        orderId: p.order_id,
        paymentStatus: pp.status,
        orderStatus: loadOrder(db, input.storeId, p.order_id).status,
        alerts,
        postCommit,
      };
    };
    let kind = input.kind;
    let status = input.status;
    let refundOverride: PaymentWebhookInput['refund'] | undefined;
    if (confirmed) {
      const confirmedKind = confirmed.kind === 'authorize' ? 'authorize' : confirmed.kind;
      const foldRefund = (c: ConfirmedTransaction['status']) =>
        c === 'SUCCESS' ? 'completed' : c === 'FAILURE' ? 'failed' : 'pending';
      const mismatch =
        confirmedKind !== input.kind ||
        (input.kind === 'payment' && foldStatus(confirmed.status) !== input.status) ||
        (input.kind === 'refund' && foldRefund(confirmed.status) !== input.refund?.status);
      addPaymentEvent(db, {
        storeId: input.storeId,
        paymentId: p.id,
        orderId: p.order_id,
        eventType: mismatch ? 'webhook_corrected' : 'webhook_confirmed',
        from: p.status,
        provider: input.provider,
        details: {
          claimed: { kind: input.kind, status: input.status ?? input.refund?.status },
          confirmed,
          source: 'gateway',
        },
        now,
      });
      if (confirmedKind === 'authorize') return finish('ignored', 'authorized only');
      if (confirmedKind !== input.kind) {
        // the delivery was relabelled (payment <-> refund): the gateway record has no amount/id for the other kind, so
        // NOTHING is applied; a human looks (fail closed)
        alerts.push({
          kind: 'webhook_kind_mismatch',
          paymentId: p.id,
          orderId: p.order_id,
          body: `Order ${o.order_number}: ${input.provider} delivered a ${input.kind} but the gateway record says ${confirmedKind}. Nothing applied.`,
        });
        return finish('held', 'kind mismatch');
      }
      if (kind === 'payment') status = foldStatus(confirmed.status);
      // the GATEWAY's refund status is what is applied, not the delivery's label
      if (kind === 'refund' && input.refund)
        refundOverride = { ...input.refund, status: foldRefund(confirmed.status) };
    }
    if (kind === 'refund')
      return applyRefundWebhook({
        db,
        input: refundOverride ? { ...input, refund: refundOverride } : input,
        p,
        o,
        now,
        alerts,
        postCommit,
        finish,
        confirmedRefund: confirmed?.kind === 'refund',
      });
    return applyPaymentWebhook({
      db,
      input,
      p,
      o,
      now,
      alerts,
      postCommit,
      finish,
      status: status ?? 'pending',
    });
  });
}

function replayResult(db: SyncSql, storeId: string, p: PaymentRow): ApplyResult {
  const pp = loadPayment(db, storeId, p.id);
  return {
    outcome: 'replayed',
    paymentId: p.id,
    orderId: p.order_id,
    paymentStatus: pp.status,
    orderStatus: loadOrder(db, storeId, p.order_id).status,
    alerts: [],
    postCommit: [],
  };
}

interface Ctx {
  db: SyncSql;
  input: PaymentWebhookInput;
  p: PaymentRow;
  o: OrderRow;
  now: number;
  alerts: Alert[];
  postCommit: ApplyResult['postCommit'];
  finish: (outcome: ApplyResult['outcome'], note: string) => ApplyResult;
}

const LIVE_PAYMENT = new Set(['completed', 'refunded', 'partially_refunded', 'disputed']);

/** A booked parcel that still asks the customer for cash. A failed read answers no: it must not fail the capture. */
function parcelStillCollects(db: SyncSql, orderId: string): boolean {
  try {
    return (
      db.all(
        `SELECT 1 FROM shipments WHERE order_id = ? AND cod_amount > 0
           AND status NOT IN ('delivered', 'cancelled', 'returned', 'creation_failed') LIMIT 1`,
        [orderId]
      ).length > 0
    );
  } catch {
    return false;
  }
}

/** The order is waiting to be collected in cash: an open cash row. A failed read answers no, as above. */
function cashStillOpen(db: SyncSql, orderId: string): boolean {
  try {
    return (
      db.all(
        `SELECT 1 FROM payments WHERE order_id = ? AND provider = 'cod'
           AND status NOT IN ('failed', 'cancelled', 'expired') LIMIT 1`,
        [orderId]
      ).length > 0
    );
  } catch {
    return false;
  }
}

function applyPaymentWebhook(c: Ctx & { status: WebhookPaymentStatus }): ApplyResult {
  const { db, input, p, o, now, alerts, postCommit, finish, status } = c;
  const meta = parse(p.metadata);
  // Money already captured is never downgraded by a stale or contradictory notice: record it, keep the state, alert.
  // (a replayed `completed` over a refunded / partially refunded / disputed payment is the same downgrade)
  const FINANCIAL_AFTER_CAPTURE = new Set(['refunded', 'partially_refunded', 'disputed']);
  if (
    (LIVE_PAYMENT.has(p.status) && status !== 'completed' && status !== 'refunded') ||
    (status === 'completed' && FINANCIAL_AFTER_CAPTURE.has(p.status))
  ) {
    addPaymentEvent(db, {
      storeId: input.storeId,
      paymentId: p.id,
      orderId: p.order_id,
      eventType: 'webhook',
      from: p.status,
      provider: input.provider,
      payload: input.rawPayload,
      details: {
        ignored: 'would_downgrade_captured_payment',
        webhookStatus: status,
        webhookEvent: input.event ?? null,
      },
      now,
    });
    alerts.push({
      kind: 'payment_downgrade_ignored',
      paymentId: p.id,
      orderId: p.order_id,
      body: `Order ${o.order_number}: ${input.provider} reported ${status} for a payment already ${p.status}; state kept. Check the provider dashboard.`,
    });
    return finish('ignored', 'no downgrade');
  }
  // COD-SWITCH-1216: the order is being paid in cash (an open cash row) and an ONLINE capture still arrives for it, through a link
  // that was declined before the merchant switched to cash. The money is a fact: recorded in full on the payment, never rejected
  // (MONEY-FACT-1 / M13), but the order is NOT confirmed or paid a second time and the cash row is untouched; held like an amount
  // mismatch (so no cash can be set up or booked over it) and an alert tells the merchant to give the customer the money back.
  // A link CLOSED by the switch to cash (status cancelled + cancelReason switched_to_cash) is TERMINAL: any notice that is not a
  // capture (a new decline, a pending transaction, a failed poll, a refund notice) is recorded in payment_events only and never
  // rewrites the row (status, paidAmount); a capture ALWAYS goes through the hold below; once held, only an explicit merchant /
  // admin action changes it. (A link opened on purpose for a cash order is a live row and settles the order as before.)
  if (
    p.provider !== 'cod' &&
    p.status === 'cancelled' &&
    meta.cancelReason === 'switched_to_cash'
  ) {
    const alreadyHeld = meta.mismatchReason === 'late_capture_after_cash';
    if (status !== 'completed' || alreadyHeld) {
      addPaymentEvent(db, {
        storeId: input.storeId,
        paymentId: p.id,
        orderId: p.order_id,
        eventType: 'webhook',
        from: p.status,
        provider: input.provider,
        payload: input.rawPayload,
        details: {
          ignored: alreadyHeld ? 'late_capture_already_held' : 'closed_by_cash_switch',
          webhookStatus: status,
          webhookEvent: input.event ?? null,
        },
        now,
      });
      return finish('ignored', 'closed by cash switch');
    }
    const paid = typeof input.amount === 'number' ? input.amount : null;
    addPaymentEvent(db, {
      storeId: input.storeId,
      paymentId: p.id,
      orderId: p.order_id,
      eventType: 'reconciliation',
      userId: input.triggeredByUserId ?? null,
      from: p.status,
      provider: input.provider,
      payload: input.rawPayload,
      details: {
        reason: 'late_capture_after_cash',
        paidAmountFils: paid,
        paidCurrency: input.currency ?? null,
        webhookEvent: input.event ?? null,
      },
      now,
    });
    db.run('UPDATE payments SET metadata = ?, updated_at = ? WHERE id = ?', [
      JSON.stringify({
        ...meta,
        webhookEvent: input.event ?? null,
        paymentMethod: input.paymentMethod ?? null,
        paidCurrency: input.currency ?? null,
        paidAmount: paid,
        // the capture is recorded HERE only (the row stays `cancelled`, `refunded_amount` 0): see applyRefundWebhook
        lateCaptureMinor: paid ?? 0,
        lateCaptureAt: new Date(now).toISOString(),
        amountMismatch: true,
        mismatchReason: 'late_capture_after_cash',
      }),
      now,
      p.id,
    ]);
    alerts.push({
      kind: 'late_capture_after_cash',
      paymentId: p.id,
      orderId: p.order_id,
      body: `Order ${o.order_number}: ${input.provider} captured ${paid ?? 'an unknown amount'} ${input.currency ?? ''} through an old payment link after the order was switched to cash on delivery. The capture is recorded; the order was NOT marked paid twice. Give the customer the money back or cancel the cash collection.`,
      context: { reason: 'late_capture_after_cash', paid, orderNumber: o.order_number },
    });
    return finish('held', 'late_capture_after_cash');
  }
  // A payment HELD for its amount (a signed message said money was taken) keeps its recorded paid amount, its hold and its
  // state through ANY answer that is not a capture: a status poll or a signed per-attempt callback (Paymob and Kashier send one
  // per card attempt) that says failed / expired / cancelled / pending, whatever state the row is in (a held row can already be
  // `failed` by an earlier declined attempt). Recorded once per answer (a repeated answer is a replay) and, when it says the
  // payment did not go through, alerted. Only a capture that states the amount due clears the hold. Never drop the money fact.
  if (status !== 'completed' && meta.amountMismatch === true) {
    const saysNotPaid = status !== 'pending' && status !== 'processing';
    const reason = saysNotPaid ? 'failed_answer_on_held_payment' : 'pending_answer_on_held_payment';
    addPaymentEvent(db, {
      storeId: input.storeId,
      paymentId: p.id,
      orderId: p.order_id,
      eventType: 'reconciliation',
      userId: input.triggeredByUserId ?? null,
      from: p.status,
      provider: input.provider,
      payload: input.rawPayload,
      details: {
        reason,
        gatewayStatus: status,
        webhookEvent: input.event ?? null,
        expectedFils: p.amount,
        recordedPaidFils: meta.paidAmount ?? null,
      },
      now,
    });
    // its own kind (and so its own alert title): a declined card attempt on a held payment must never share a throttle bucket
    // with a real short capture's `amount_mismatch`, which would swallow the second
    if (saysNotPaid)
      alerts.push({
        kind: 'failed_answer_on_held_payment',
        paymentId: p.id,
        orderId: p.order_id,
        body: `Order ${o.order_number}: the ${input.provider} payment is held for its amount (a message said money was taken) but ${input.eventId.startsWith('status-poll:') ? 'a status check' : 'a gateway message'} now says ${status}. The recorded amount and the hold are kept; check the payment at the provider before cancelling or fulfilling.`,
        context: {
          expected: p.amount,
          expectedCurrency: p.currency,
          recordedPaid: meta.paidAmount ?? null,
          reason,
        },
      });
    return finish('held', reason);
  }
  // Paid-amount reconciliation (money-integrity F3, review I-4 of PR 455): a `completed` delivery confirms the order ONLY when
  // it states the amount due (within the tolerance) in the payment's currency. Short, over, a missing amount or another
  // currency is an external money fact: recorded in full on the payment (never rejected, never lost), the order NOT marked
  // paid, a P1 raised for a human.
  const amountGiven = typeof input.amount === 'number' && Number.isFinite(input.amount);
  // A payment already HELD for its amount stays held through a status answer that stated none (`amountUnverified`): that
  // answer's `amount` is our own expected figure, so it proves nothing. Only a message that states a real amount and currency
  // matching what is due clears it (below). Recorded and alerted ONCE: the poll's event id for "stated nothing" is fixed, so the
  // next polls are replays and write nothing.
  if (
    status === 'completed' &&
    input.amountUnverified === true &&
    meta.amountMismatch === true &&
    p.status !== 'completed'
  ) {
    addPaymentEvent(db, {
      storeId: input.storeId,
      paymentId: p.id,
      orderId: p.order_id,
      eventType: 'reconciliation',
      userId: input.triggeredByUserId ?? null,
      from: p.status,
      provider: input.provider,
      payload: input.rawPayload,
      details: {
        reason: 'held_stays_held',
        expectedFils: p.amount,
        source: 'status_answer_without_amount',
      },
      now,
    });
    alerts.push({
      kind: 'amount_mismatch',
      paymentId: p.id,
      orderId: p.order_id,
      body: `Order ${o.order_number}: the ${input.provider} payment is still held for its amount. A status check that states no amount does not change that. NOT marked paid: check the amount at the provider before fulfilling.`,
      context: { expected: p.amount, expectedCurrency: p.currency, reason: 'held_stays_held' },
    });
    return finish('held', 'held_stays_held');
  }
  const mismatch: null | 'paid_amount_missing' | 'paid_currency_mismatch' | 'paid_amount_mismatch' =
    status !== 'completed'
      ? null
      : !amountGiven
        ? 'paid_amount_missing'
        : input.currency !== p.currency
          ? 'paid_currency_mismatch'
          : Math.abs(p.amount - (input.amount as number)) > AMOUNT_TOLERANCE_FILS
            ? 'paid_amount_mismatch'
            : null;
  // A status poll (its event id carries what the gateway STATED) that tells an already captured payment nothing new writes
  // nothing: no unverified-mark on a verified payment, no second event, no second fan-out. Answers that DO say something
  // (a stated short / over / other-currency amount, a matching amount that verifies a status-only capture or clears a hold)
  // go on below. This also keeps the ids a poll filed BEFORE the id carried the amount (`status-poll:<ref>:completed`)
  // from meaning a second settlement: the first poll with the new id finds the payment captured and is ignored.
  if (
    status === 'completed' &&
    p.status === 'completed' &&
    input.eventId.startsWith('status-poll:') &&
    (input.amountUnverified === true ||
      (mismatch === null && meta.amountUnverified !== true && meta.amountMismatch !== true))
  )
    return finish('ignored', 'poll_adds_nothing');
  // the order was already confirmed by a status-only poll at the full amount (#625): a short / other-currency signed
  // webhook now means the customer was treated as paid in full when they were not
  const confirmedByStatusOnly = p.status === 'completed' && meta.amountUnverified === true;
  if (mismatch) {
    addPaymentEvent(db, {
      storeId: input.storeId,
      paymentId: p.id,
      orderId: p.order_id,
      eventType: 'reconciliation',
      userId: input.triggeredByUserId ?? null,
      from: p.status,
      provider: input.provider,
      payload: input.rawPayload,
      details: {
        reason: mismatch,
        expectedFils: p.amount,
        expectedCurrency: p.currency,
        paidAmountFils: amountGiven ? input.amount : null,
        paidCurrency: input.currency ?? null,
        webhookEvent: input.event ?? null,
      },
      now,
    });
    db.run('UPDATE payments SET metadata = ?, updated_at = ? WHERE id = ?', [
      JSON.stringify({
        ...meta,
        webhookEvent: input.event ?? null,
        paymentMethod: input.paymentMethod ?? null,
        paidCurrency: input.currency ?? null,
        paidAmount: amountGiven ? input.amount : null,
        amountMismatch: true,
        mismatchReason: mismatch,
      }),
      now,
      p.id,
    ]);
    alerts.push({
      kind: 'amount_mismatch',
      paymentId: p.id,
      orderId: p.order_id,
      body: confirmedByStatusOnly
        ? `Order ${o.order_number}: ${input.provider} webhook reports paid ${amountGiven ? input.amount : 'no amount'} ${input.currency ?? '(no currency)'} but the amount due is ${p.amount} ${p.currency} (${mismatch}). The order was ALREADY confirmed by a status-only check at the full amount: settle the difference with the customer before fulfilling.`
        : `Order ${o.order_number}: ${input.provider} webhook reports paid ${amountGiven ? input.amount : 'no amount'} ${input.currency ?? '(no currency)'} but the amount due is ${p.amount} ${p.currency} (${mismatch}). NOT marked paid.`,
      context: {
        expected: p.amount,
        expectedCurrency: p.currency,
        paid: amountGiven ? input.amount : null,
        paidCurrency: input.currency ?? null,
        reason: mismatch,
        confirmedByStatusOnly,
      },
    });
    return finish('held', mismatch);
  }
  let orderStatus: 'pending' | 'confirmed' = 'pending';
  let orderPay: 'unpaid' | 'paid' | 'failed' | 'refunded' = 'unpaid';
  if (status === 'completed') {
    orderStatus = 'confirmed';
    orderPay = 'paid';
  } else if (status === 'failed' || status === 'expired' || status === 'cancelled')
    orderPay = 'failed';
  else if (status === 'refunded') orderPay = 'refunded';
  // assert the ORDER transition BEFORE any write (a throw rolls the whole section back, nothing is half-applied)
  // an order the merchant already moved on (processing / shipped / delivered) is marked PAID without moving its
  // fulfilment status (P08-2 c), so a capture is never refused for ever; cancelled / refunded still throw
  const fulfilled = ['processing', 'shipped', 'delivered'].includes(o.status);
  // (a failure never sets the order status, so only the confirming and refunding statuses assert a transition)
  // A gateway capture/refund is an EXTERNAL money fact (MONEY-FACT-1, Ruling CF-OPUS-3): when the order cannot take the
  // transition (cancelled / expired hold, already refunded) the payment is still recorded in full, the order status is kept,
  // the order is flagged for review and an alert is raised. Never a throw: that would roll the whole section back and lose it.
  let blockedTransition = false;
  if (
    ((status === 'completed' && !fulfilled) || status === 'refunded') &&
    o.status !== orderStatus &&
    !ORDER_STATUS_TRANSITIONS[o.status]?.includes(orderStatus)
  )
    blockedTransition = true;
  // the order was already settled by another path (pull-side confirm, an earlier event): no second fan-out
  const orderWasPaid = o.payment_status === 'paid';
  // #625: a status-only confirmation is marked so a person can tell it apart; the first signed webhook that STATES the
  // amount (and matched it, above) clears the mark
  const unverified = status === 'completed' && input.amountUnverified === true;
  const nextMeta: Record<string, unknown> = {
    ...meta,
    webhookEvent: input.event ?? null,
    paymentMethod: input.paymentMethod ?? null,
    paidCurrency: input.currency ?? null,
    paidAmount: input.amount ?? null,
  };
  // who verified a status-only capture THIS time: a signed message, or a status answer we fetched that stated the amount due
  let verifiedBy: 'signed_webhook' | 'status_poll_stated' | null = null;
  if (unverified && meta.amountUnverified !== false) {
    nextMeta.amountUnverified = true;
    nextMeta.amountSource = 'status_poll_expected';
  } else if (status === 'completed' && !input.amountUnverified && meta.amountUnverified === true) {
    verifiedBy = input.eventId.startsWith('status-poll:') ? 'status_poll_stated' : 'signed_webhook';
    nextMeta.amountUnverified = false;
    nextMeta.amountSource = verifiedBy;
    nextMeta.amountVerifiedAt = new Date(now).toISOString();
  }
  // a message that states a real amount and currency matching what is due (it passed the check above) clears an earlier hold
  if (status === 'completed' && !input.amountUnverified && meta.amountMismatch === true) {
    nextMeta.amountMismatch = false;
    nextMeta.amountMismatchClearedAt = new Date(now).toISOString();
  }
  db.run('UPDATE payments SET status = ?, paid_at = ?, metadata = ?, updated_at = ? WHERE id = ?', [
    status,
    input.paidAt ?? (status === 'completed' ? now : null),
    JSON.stringify(nextMeta),
    now,
    p.id,
  ]);
  if (status === 'completed') {
    // money of the other payment is still held while it is completed, partly refunded or disputed
    const dup = db.all(
      "SELECT count(*) AS n FROM payments WHERE order_id = ? AND status IN ('completed', 'partially_refunded', 'disputed') AND id <> ?",
      [p.order_id, p.id]
    )[0].n as number;
    if (dup > 0)
      alerts.push({
        kind: 'duplicate_capture',
        paymentId: p.id,
        orderId: p.order_id,
        body: `Order ${o.order_number}: a second payment was captured for this order (customer paid twice).`,
        context: { orderNumber: o.order_number },
      });
    // PAY-CHECK-BEFORE-RETRY-1222: online money on an order meant to be collected in cash. The money is recorded and the
    // order goes to paid; the merchant is told every time, urgently when a booked parcel still asks for the cash.
    else if (p.provider !== 'cod') {
      const booked = parcelStillCollects(db, p.order_id);
      if (booked || cashStillOpen(db, p.order_id))
        alerts.push({
          kind: booked ? 'paid_online_on_cash_order' : 'paid_online_cash_chosen',
          paymentId: p.id,
          orderId: p.order_id,
          body: booked
            ? `Order ${o.order_number}: paid online after the parcel was booked to collect cash. Stop the courier collecting it.`
            : `Order ${o.order_number}: paid online although cash was chosen. Do not collect cash for it.`,
          context: { orderNumber: o.order_number },
        });
    }
  }
  addPaymentEvent(db, {
    storeId: input.storeId,
    paymentId: p.id,
    orderId: p.order_id,
    eventType: 'webhook',
    from: p.status,
    to: status,
    provider: input.provider,
    payload: input.rawPayload,
    details: {
      webhookEvent: input.event ?? null,
      paymentMethod: input.paymentMethod ?? null,
      paidCurrency: input.currency ?? null,
      paidAmount: input.amount ?? null,
      ...(unverified
        ? { reason: 'confirmed_by_status_only', amountUnverified: true }
        : verifiedBy === 'signed_webhook'
          ? { reason: 'amount_verified_by_webhook' }
          : verifiedBy === 'status_poll_stated'
            ? { reason: 'amount_verified_by_status_poll' }
            : {}),
    },
    now,
  });
  // A failure only ever moves an UNPAID order (a paid / refunded one keeps its state, P08-2 a), and never an order with ANY payment
  // held for its amount: a failed answer on payment B leaves alone the order whose payment A a message said took money. The
  // hold is per ORDER; this payment's own row is still written above.
  const otherPaymentHeld =
    orderPay === 'failed' &&
    db.all(
      "SELECT 1 AS x FROM payments WHERE order_id = ? AND id <> ? AND json_extract(metadata, '$.amountMismatch') = 1 LIMIT 1",
      [p.order_id, p.id]
    ).length > 0;
  const failureOnSettledOrder =
    orderPay === 'failed' && (o.payment_status !== 'unpaid' || otherPaymentHeld);
  if (blockedTransition) {
    addOrderEvent(
      db,
      input.storeId,
      o.id,
      o.status,
      o.status,
      {
        via: 'payment_webhook',
        provider: input.provider,
        review:
          status === 'completed'
            ? 'captured_on_unconfirmable_order'
            : 'refund_on_unreversible_order',
        paymentId: p.id,
        paymentStatus: status,
      },
      now
    );
    alerts.push({
      kind:
        status === 'completed' ? 'captured_on_unconfirmable_order' : 'refund_on_unreversible_order',
      paymentId: p.id,
      orderId: p.order_id,
      body:
        status === 'completed'
          ? `Order ${o.order_number}: ${input.provider} CAPTURED the payment but the order is ${o.status}. The capture is recorded and the order flagged for review; refund the customer or restore the order.`
          : `Order ${o.order_number}: ${input.provider} reports a refund but the order is ${o.status}, which cannot move to refunded. Recorded on the payment; reverse the order by hand.`,
      context: { orderStatus: o.status, paymentStatus: status },
    });
  }
  if (status !== 'pending' && status !== 'processing' && !failureOnSettledOrder) {
    db.run(
      'UPDATE orders SET status = ?, payment_status = ?, updated_at = ? WHERE id = ? AND store_id = ?',
      [
        orderStatus === 'confirmed' && !fulfilled && !blockedTransition ? 'confirmed' : o.status,
        orderPay,
        now,
        o.id,
        input.storeId,
      ]
    );
    if (orderStatus === 'confirmed' && o.status !== 'confirmed' && !fulfilled && !blockedTransition)
      addOrderEvent(
        db,
        input.storeId,
        o.id,
        o.status,
        'confirmed',
        { via: 'payment_webhook', provider: input.provider },
        now
      );
  }
  // COD-RECEIPT-ATOMIC-1 / INSTAPAY-RECEIPT-AT-PAYMENT-1: a COD or InstaPay order paid through a gateway (a merchant payment link)
  // never passes the COD settle or InstaPay confirm paths, so its receipt is issued here, in this same section; a failure is
  // recorded as pending (never aborts the capture) and alerted. An order that already holds a number gets it back (one number).
  const deferredMethod =
    status === 'completed' &&
    orderPay === 'paid' &&
    !orderWasPaid &&
    !blockedTransition &&
    !failureOnSettledOrder
      ? deferredReceiptMethod(db, o.id)
      : null;
  if (deferredMethod) {
    const r = issueCodReceiptTolerant(db, input.storeId, o.id, o.order_number, now);
    if (r.status === 'pending')
      alerts.push({
        kind: deferredMethod === 'cod' ? 'cod_receipt_pending' : 'instapay_receipt_pending',
        paymentId: p.id,
        orderId: o.id,
        body:
          deferredMethod === 'cod'
            ? `Order ${o.order_number}: the ${input.provider} payment captured the cash of a cash-on-delivery order but its receipt number was not issued (${r.error ?? 'unknown'}). The hourly repair retries it.`
            : `Order ${o.order_number}: the ${input.provider} payment covered an InstaPay order but its receipt number was not issued (${r.error ?? 'unknown'}). The hourly repair retries it.`,
        context: { error: r.error },
      });
  }
  if (status === 'completed' && !orderWasPaid && !blockedTransition) postCommit.push('order_paid');
  else if (
    (status === 'failed' || status === 'expired' || status === 'cancelled') &&
    !failureOnSettledOrder
  )
    postCommit.push('payment_failed');
  return finish('applied', status);
}

/**
 * Every payment of the store still HELD for its amount (`amountMismatch`: a signed message said money was taken, not the amount
 * due), oldest first, read only, for the auto-cancel sweep's nightly reminder. It does not depend on the sweep's cancel list, so a
 * hold is named whatever its order is doing: paid by another payment, moved out of pending, switched to cash (a late capture),
 * or skipped tonight because the provider could not be reached. A hold stops waiting for a person when a message stating the
 * amount due clears it (`amountMismatch` false) or when the sweep released it because the gateway refunded it in full (its
 * `held_payment_refunded_released` event). `payments` holds at most `take` rows (1-100, default 50); `total` counts all of them.
 */
export function heldPaymentListOp(
  db: SyncSql,
  storeId: string,
  a: Record<string, unknown>
): {
  total: number;
  payments: Array<{ paymentId: string; orderId: string; orderNumber: string; provider: string }>;
} {
  const take =
    typeof a.take === 'number' && Number.isFinite(a.take)
      ? Math.min(Math.max(1, Math.trunc(a.take)), 100)
      : 50;
  const rows = db.all(
    `WITH held AS MATERIALIZED (
       SELECT p.id AS id, p.order_id AS order_id, p.provider AS provider, p.created_at AS created_at,
              o.order_number AS order_number
         FROM payments p JOIN orders o ON o.id = p.order_id
        WHERE o.store_id = ?1 AND o.deleted_at IS NULL
          AND json_extract(p.metadata, '$.amountMismatch') = 1
          AND NOT EXISTS (
            SELECT 1 FROM payment_events e
             WHERE e.payment_id = p.id AND e.event_type = 'reconciliation'
               AND json_extract(e.details, '$.reason') = 'held_payment_refunded_released'))
     SELECT id, order_id, provider, order_number, (SELECT COUNT(*) FROM held) AS n
       FROM held
      ORDER BY created_at ASC, id ASC
      LIMIT ?2`,
    [storeId, take]
  );
  if (rows.length === 0) return { total: 0, payments: [] };
  return {
    total: Number(rows[0]!.n),
    payments: rows.map(r => ({
      paymentId: r.id as string,
      orderId: r.order_id as string,
      orderNumber: String(r.order_number),
      provider: r.provider as string,
    })),
  };
}

function applyRefundWebhook(c: Ctx & { confirmedRefund: boolean }): ApplyResult {
  const { db, input, p, o, now, alerts, postCommit, finish } = c;
  const r = input.refund;
  if (!r) throw err('BAD_WEBHOOK', 'a refund event carries a refund', 400);
  const events = db
    .all(
      'SELECT event_type, created_at, details FROM payment_events WHERE payment_id = ? AND event_type IN (' +
        [REFUND_CLAIM_EVENT, ...CLOSING_EVENTS].map(() => '?').join(', ') +
        ')',
      [p.id, REFUND_CLAIM_EVENT, ...CLOSING_EVENTS]
    )
    .map(e => ({
      eventType: e.event_type as string,
      createdAt: e.created_at as number,
      details: parse(e.details),
    }));
  // Fawry's amount-less notice ref is not proven unique per refund: a repeat is never silently 'seen' and its id is never filed
  const fawryAmountless =
    input.provider === 'fawry' && !(typeof r.amount === 'number' && r.amount > 0);
  const consumeByOwnId = () => {
    const cid = executedClaimForRefundId({
      events,
      refundId: r.refundId,
      executedEvent: REFUND_EXECUTED_EVENT,
      closingEvents: [
        REFUND_RELEASED_EVENT,
        REFUND_INDETERMINATE_EVENT,
        REFUND_RECONCILED_EVENT,
        REFUND_ABSORBED_EVENT,
      ],
    });
    if (cid)
      addPaymentEvent(db, {
        storeId: input.storeId,
        paymentId: p.id,
        orderId: p.order_id,
        eventType: REFUND_ABSORBED_EVENT,
        provider: input.provider,
        details: { claimId: cid, refundId: r.refundId, via: 'id_match' },
        now,
      });
  };
  const meta = parse(p.metadata);
  // COD-SWITCH-1216: a link CLOSED by the switch to cash that later took a capture ("late capture", held) is refunded from the
  // provider dashboard once the merchant follows the alert. That money was never part of this order's books: the row KEEPS its
  // status `cancelled` and `refunded_amount` stays 0, so no order-level reader (refundable balance, revenue, the cash-account
  // lookups, the overcharge sweep) can ever count it. The capture and its refund are recorded in the row's metadata and in
  // payment_events only. The order and the cash row are never touched. Recorded in full, never rejected (M13).
  if (p.provider !== 'cod' && meta.cancelReason === 'switched_to_cash') {
    const seen = Array.isArray(meta.lateCaptureRefundIds)
      ? (meta.lateCaptureRefundIds as string[])
      : [];
    if (r.status !== 'completed' || seen.includes(r.refundId)) {
      addPaymentEvent(db, {
        storeId: input.storeId,
        paymentId: p.id,
        orderId: p.order_id,
        eventType: 'webhook',
        from: p.status,
        provider: input.provider,
        payload: input.rawPayload,
        details: {
          flavour: 'refund',
          ignored:
            r.status !== 'completed'
              ? 'late_capture_refund_not_completed'
              : 'late_capture_refund_seen',
          refundId: r.refundId,
          refundStatus: r.status,
        },
        now,
      });
      return finish('ignored', 'late capture refund');
    }
    const captured = typeof meta.lateCaptureMinor === 'number' ? meta.lateCaptureMinor : 0;
    const refundedNow = typeof r.amount === 'number' && r.amount > 0 ? Math.round(r.amount) : 0;
    const refundedTotal =
      (typeof meta.lateCaptureRefundedMinor === 'number' ? meta.lateCaptureRefundedMinor : 0) +
      refundedNow;
    db.run('UPDATE payments SET metadata = ?, updated_at = ? WHERE id = ?', [
      JSON.stringify({
        ...meta,
        lateCaptureRefundIds: [...seen, r.refundId],
        lateCaptureRefundedMinor: refundedTotal,
        lateCaptureRefundedAt: new Date(now).toISOString(),
        lateCaptureRefunded: captured > 0 && refundedTotal >= captured,
      }),
      now,
      p.id,
    ]);
    addPaymentEvent(db, {
      storeId: input.storeId,
      paymentId: p.id,
      orderId: p.order_id,
      eventType: 'late_capture_refunded',
      provider: input.provider,
      payload: input.rawPayload,
      details: {
        refundId: r.refundId,
        refundedMinor: refundedNow,
        refundedTotalMinor: refundedTotal,
        lateCaptureMinor: captured,
        note: 'late capture refunded on its own payment row (metadata only); the order and the cash row are untouched',
      },
      now,
    });
    if (refundedNow === 0 || (captured > 0 && refundedTotal > captured))
      alerts.push({
        kind: 'late_capture_refund_unclear',
        paymentId: p.id,
        orderId: p.order_id,
        body: `Order ${o.order_number}: ${input.provider} reported refund ${r.refundId} of a late capture as ${refundedNow === 0 ? 'completed without an amount' : `${refundedTotal} piastres against a capture of ${captured}`}. Recorded on the payment only; check the provider dashboard.`,
      });
    return finish('applied', 'late capture refunded');
  }
  const prevStatus = (meta.refundStatus as string | undefined) ?? 'pending';
  if (
    !fawryAmountless &&
    isRefundEventAlreadySeen({
      metadata: meta,
      refundId: r.refundId,
      status: r.status,
      previousPaymentStatus: prevStatus,
    })
  ) {
    if (r.status === 'completed') consumeByOwnId();
    return finish('ignored', 'refund event matches stored status');
  }

  const completed = r.status === 'completed';
  // only a COMPLETED refund can be reconciled with (and consume) a claim
  const inFlightClaims = completed
    ? selectInFlightClaims({
        events,
        now,
        claimEvent: REFUND_CLAIM_EVENT,
        closingEvents: CLOSING_EVENTS,
      })
    : [];
  const amountless = !(typeof r.amount === 'number' && r.amount > 0);
  // An amount-less Fawry notice is attributed to ONE executed claim of ours on positive evidence, else held + alerted.
  const correlatedClaimId =
    completed && amountless && input.provider === 'fawry'
      ? correlateSettleNotice({
          events,
          noticeRef: r.refundId,
          now,
          claimEvent: REFUND_CLAIM_EVENT,
          executedEvent: REFUND_EXECUTED_EVENT,
          closingEvents: [
            REFUND_RELEASED_EVENT,
            REFUND_INDETERMINATE_EVENT,
            REFUND_RECONCILED_EVENT,
            REFUND_ABSORBED_EVENT,
          ],
        })
      : null;
  // Kashier: the refund API's id is not proven equal to the webhook's transactionId. With an own executed claim still
  // open, an unknown id is HELD (never auto-booked); an operator matches it (matchRefundToClaim).
  const openExecuted =
    completed &&
    input.provider === 'kashier' &&
    selectOpenExecutedClaims({
      events,
      now,
      claimEvent: REFUND_CLAIM_EVENT,
      executedEvent: REFUND_EXECUTED_EVENT,
      closingEvents: [
        REFUND_RELEASED_EVENT,
        REFUND_INDETERMINATE_EVENT,
        REFUND_RECONCILED_EVENT,
        REFUND_ABSORBED_EVENT,
      ],
    }).length > 0;
  // A refund of ours without an answer is already in `refunded_amount`, so its confirmation is matched, never added: the oldest one
  // of exactly this amount, else the only one waiting (the provider's figure then replaces ours, and a person is told).
  const reported = !amountless && r.amount! <= p.amount ? r.amount! : 0;
  const unanswered =
    completed &&
    reported > 0 &&
    !openExecuted &&
    !readAccountedRefundEventIds(meta).includes(r.refundId) &&
    !inFlightClaims.some(c => c.amount === reported)
      ? unansweredClaims(events, now)
      : [];
  const waiting = unanswered.filter(c => !c.reconciled);
  const answered =
    unanswered.find(c => c.amount === reported) ??
    (waiting.length === 1 && inFlightClaims.length === 0 && !meta.refundExcessMinor
      ? waiting[0]
      : undefined);
  const correction = answered ? reported - answered.amount : 0;
  // A call of ours that is still running, for exactly this amount. Named here because the settlement rule does not read an amount of
  // the WHOLE payment as evidence: such a confirmation stayed unmatched, and if the answer was then lost the refund was never booked.
  const running = reported
    ? inFlightClaims.filter(c => c.amount === reported).sort((x, y) => x.createdAt - y.createdAt)[0]
    : undefined;
  const s0 = resolveRefundSettlement({
    paymentAmount: p.amount,
    alreadyRefunded: p.refunded_amount + correction,
    reported: [r.amount],
    reportedEventId: r.refundId,
    accountedEventIds: readAccountedRefundEventIds(meta),
    inFlightClaims: answered ? [{ ...answered, amount: reported }] : inFlightClaims,
    correlatedClaimId: (answered ?? running)?.claimId ?? correlatedClaimId,
    openExecutedClaimWithUnverifiedId: openExecuted,
    accountedByOwnClaims: countedByOpenClaims(events, p.refunded_amount),
  });
  // only a COMPLETED refund is accounted: a pending / failed notice must not file its id (that would make the real, later
  // completed refund look already counted and it would never be added)
  // Row 3692 (M13: record, clamp, alert, never abort). The merchant paid the WHOLE charge back by hand (`recordManualRefund`: status
  // refunded, refunded_amount = amount, source manual_record, no provider refund id, no claim of ours ever) and now the provider
  // reports a refund of its own with an id nothing has counted. Nothing of ours is in flight, so it cannot be the settle notice of
  // a claim: it is a SECOND payout. The shared settlement rule cannot see that (it reads "an amount that equals the whole payment" and
  // "provenance unknown" as no evidence), so it is counted here: the whole reported amount is surplus over the charge, which the
  // clamp, the `refund_exceeds_charge` event and the P1 alert below then record. An event with no amount cannot be quantified and
  // keeps the old hold.
  const lateSecondPayout =
    completed &&
    p.status === 'refunded' &&
    p.refunded_amount >= p.amount &&
    meta.refundSource === 'manual_record' &&
    // (accounted ids may exist: an EARLIER late payout of this kind filed its id; every later distinct id is a further payout.
    // A real provider refund we ever claimed has a claim event, which is excluded below.)
    !readAccountedRefundEventIds(meta).includes(r.refundId) &&
    !events.some(e => e.eventType === REFUND_CLAIM_EVENT) &&
    typeof r.amount === 'number' &&
    Number.isSafeInteger(r.amount) &&
    r.amount > 0 &&
    !answered;
  const s = lateSecondPayout
    ? {
        ...s0,
        settledTotal: p.refunded_amount + (r.amount as number),
        isFullRefund: true,
        accountedThisEvent: true,
      }
    : completed
      ? s0
      : { ...s0, accountedThisEvent: false };
  // #659 review B1: raise and record the provider's amount on the payment FIRST, in this same section, so the order
  // reversal below (its wallet give-back reads the order's one refundable balance) sees the money that already left.
  const next = {
    ...meta,
    refundId: r.refundId,
    ...(s.accountedThisEvent || (completed && s.absorbedClaimId && !fawryAmountless)
      ? { [REFUND_EVENT_IDS_KEY]: appendRefundEventId(meta, r.refundId) }
      : {}),
    refundStatus: r.status,
    [REFUND_STATUS_BY_ID_KEY]: recordRefundStatus(meta, r.refundId, r.status),
    refundReference: r.refundReference ?? (meta.refundReference as string | undefined) ?? null,
    refundStatusUpdatedAt: new Date(now).toISOString(),
  };
  const raise = completed && (p.status !== 'refunded' || correction !== 0 || lateSecondPayout);
  const newStatus = raise ? (s.isFullRefund ? 'refunded' : 'partially_refunded') : p.status;
  // M13 / MONEY-FACT-1: a provider refund or chargeback that exceeds the charge is an external money fact. It is recorded IN FULL (the
  // payment event and `metadata.refundExcessMinor` carry the provider's amount and the overshoot), the `refunded_amount` bookkeeping column is
  // CLAMPED to what was charged, a P1 alert is raised, and the write is never aborted (an abort would lose the debit). One writer owns this clamp.
  const overMinor = raise ? Math.max(0, s.settledTotal - p.amount) : 0;
  const bookedTotal = raise ? Math.min(s.settledTotal, p.amount) : p.refunded_amount;
  // each further late payout ADDS to the recorded surplus (the per-event amount stays on its own `refund_exceeds_charge` event)
  const priorExcess =
    lateSecondPayout && typeof meta.refundExcessMinor === 'number' ? meta.refundExcessMinor : 0;
  const nextMeta = overMinor > 0 ? { ...next, refundExcessMinor: overMinor + priorExcess } : next;
  db.run(
    'UPDATE payments SET metadata = ?, status = ?, refunded_amount = ?, updated_at = ? WHERE id = ?',
    [JSON.stringify(nextMeta), newStatus, bookedTotal, now, p.id]
  );
  if (overMinor > 0) {
    addPaymentEvent(db, {
      storeId: input.storeId,
      paymentId: p.id,
      orderId: p.order_id,
      eventType: 'refund_exceeds_charge',
      provider: input.provider,
      details: {
        refundId: r.refundId,
        eventMinor: r.amount ?? null,
        settledMinor: s.settledTotal,
        chargedMinor: p.amount,
        overMinor,
      },
      now,
    });
    alerts.push({
      kind: 'refund_exceeds_charge',
      paymentId: p.id,
      orderId: p.order_id,
      body: `Order ${o.order_number}: ${input.provider} reports refunds totalling ${s.settledTotal} piastres on a payment of ${p.amount} (${overMinor} over). Recorded in full; the payment's refunded amount is held at the charge. Reconcile with the provider.`,
      context: {
        severity: 'P1',
        refundId: r.refundId,
        eventMinor: r.amount ?? null,
        overMinor,
      },
    });
  }
  if (answered && correction !== 0)
    alerts.push({
      kind: 'refund_confirmed_with_another_amount',
      paymentId: p.id,
      orderId: p.order_id,
      body: `Order ${o.order_number}: a refund of ${answered.amount} piastres got no answer from ${input.provider}, which now reports refund ${r.refundId} of ${reported} piastres. ${reported} is counted. Check in the provider dashboard that it is the same refund.`,
      context: { claimId: answered.claimId, refundId: r.refundId, claimed: answered.amount },
    });
  if (r.status === 'failed') {
    // a claim the merchant recorded by hand, matched by the refund id we were given, else by the amount
    const hit = events.find(e => {
      if (e.eventType !== REFUND_RECONCILED_EVENT || e.details.seenAtProvider !== true)
        return false;
      const known = events.find(
        x => x.eventType === REFUND_EXECUTED_EVENT && x.details.claimId === e.details.claimId
      )?.details.refundId;
      return known ? known === r.refundId : !r.amount || r.amount === e.details.amount;
    });
    if (hit) {
      addPaymentEvent(db, {
        storeId: input.storeId,
        paymentId: p.id,
        orderId: p.order_id,
        eventType: REFUND_REVIEW_EVENT,
        provider: input.provider,
        details: {
          claimId: hit.details.claimId,
          refundId: r.refundId,
          reason: 'failed_after_recorded_by_hand',
        },
        now,
      });
      alerts.push({
        ...failedAfterRecorded(p.order_id, hit.details.amount as number),
        paymentId: p.id,
      });
    }
  }
  const orderAlreadyReversed = o.status === 'refunded';
  // A confirmation of a refund WE sent settles against what we booked, never against its amount: a line return that uses up what
  // is left on the card is not "the whole order". Ours: the claim this event is matched to, or the one carrying its refund id.
  const tiedId =
    s.absorbedClaimId ??
    (events.find(
      e =>
        (e.eventType === REFUND_EXECUTED_EVENT || e.eventType === REFUND_ABSORBED_EVENT) &&
        e.details.refundId === r.refundId
    )?.details.claimId as string | undefined);
  const claimEvents = events.filter(e => e.eventType === REFUND_CLAIM_EVENT);
  // claims that keep the order open: some lines stay with the customer, or less than the payment was asked
  const keeping = claimEvents.filter(e => e.details.flipsOrder !== true);
  const ours = keeping.find(e => e.details.claimId === tiedId);
  const released = releasedClaims(db, p.id);
  const open = keeping.filter(e => !released.has(e.details.claimId as string));
  const answeredIds = new Set(
    events.filter(e => e.eventType === REFUND_EXECUTED_EVENT).map(e => e.details.claimId)
  );
  // An event we could not match may still be that refund: it is recorded on the payment, and nothing is done on the order.
  const mayBeOurs =
    !claimEvents.some(e => e.details.claimId === tiedId) &&
    ((!s.accountedThisEvent && open.length > 0) ||
      // added on top it exceeds the charge while one of ours still has no answer: probably the same money twice
      (s.settledTotal > p.amount && open.some(e => !answeredIds.has(e.details.claimId))));
  // the whole payment is back; the order only when no other payment of it still holds money
  const reversesOrder =
    s.isFullRefund && !ours && !mayBeOurs && !otherPaymentHolds(db, input.storeId, p);
  if (completed && s.isFullRefund && mayBeOurs && o.status !== 'refunded')
    alerts.push({
      kind: 'refund_on_unreversible_order',
      paymentId: p.id,
      orderId: p.order_id,
      body: `Order ${o.order_number}: ${input.provider} reported refund ${r.refundId} that could not be matched to the refund sent from here, so nothing was reversed or booked on the order. Check the provider dashboard.`,
    });
  let lateRefund: LateRefund | null = null;
  if (completed && !orderAlreadyReversed && reversesOrder) {
    // The gateway SAYS the money went back: that is an external fact, recorded and never rejected (CF-PAY-1). An order
    // state the machine would not leave for `refunded` does not stop the payment bookkeeping; it raises an alert.
    if (ORDER_STATUS_TRANSITIONS[o.status]?.includes('refunded') || o.status === 'refunded') {
      try {
        refundOrder(db, { storeId: input.storeId, orderId: o.id, now });
        postCommit.push('order_reversed');
      } catch (e) {
        // an order the reversal refuses (for example an unpaid pending order with no amount) never loses the provider's refund:
        // the money fact is already recorded above, so alert and carry on (M13); a redelivery then matches the stored status
        if (!(e instanceof MoneyError)) throw e;
        alerts.push({
          kind: 'refund_on_unreversible_order',
          paymentId: p.id,
          orderId: p.order_id,
          body: `Order ${o.order_number}: ${input.provider} reports a full refund but the order could not be reversed (${e.code}). The refund is recorded on the payment; reverse the order by hand.`,
        });
      }
    } else
      alerts.push({
        kind: 'refund_on_unreversible_order',
        paymentId: p.id,
        orderId: p.order_id,
        body: `Order ${o.order_number}: ${input.provider} reports a full refund but the order is ${o.status}, which cannot move to refunded. The refund is recorded on the payment; reverse the order by hand.`,
      });
  } else if (
    completed &&
    !orderAlreadyReversed &&
    !answered &&
    !lateSecondPayout && // the surplus of a second payout is not a sale reversal: nothing is booked on the order for it
    !ours && // booked by the answer, by the return, or by the confirmation standing in for the answer
    !mayBeOurs && // maybe ours: our own answer books it, so it is only recorded on the payment and alerted
    (s.accountedThisEvent || s.isFullRefund) &&
    s.settledTotal - p.refunded_amount > 0
  ) {
    // a partial out-of-band refund: booked once for exactly the accounted amount, keyed on the provider's refund id
    try {
      refundOrder(db, {
        storeId: input.storeId,
        orderId: o.id,
        amount: s.settledTotal - p.refunded_amount,
        refundKey: r.refundId,
        external: true,
        now,
      });
    } catch (e) {
      if (!(e instanceof MoneyError)) throw e;
      alerts.push({
        kind: 'partial_not_booked',
        paymentId: p.id,
        orderId: p.order_id,
        body: `Order ${o.order_number}: refund ${r.refundId} was accounted on the payment but could not be booked on the order (${e.code}). Book it by hand.`,
      });
    }
  }
  if (completed && !s.absorbedClaimId) consumeByOwnId();
  if (s.absorbedClaimId && completed) {
    // CONSUME the claim in this same section: no second webhook can match it
    addPaymentEvent(db, {
      storeId: input.storeId,
      paymentId: p.id,
      orderId: p.order_id,
      eventType: REFUND_ABSORBED_EVENT,
      provider: input.provider,
      details: {
        claimId: s.absorbedClaimId,
        refundId: r.refundId,
        amount: r.amount ?? null,
        // matched by its amount, not by an id: our refund may still come on top (heldRefunds) until there is proof
        ...(answered || running ? { inferred: true } : {}),
      },
      now,
    });
    if (answered)
      lateRefund = completeFromConfirmation(
        db,
        input.storeId,
        p,
        { claimId: answered.claimId, refundId: r.refundId, amount: reported },
        now
      );
  }
  addPaymentEvent(db, {
    storeId: input.storeId,
    paymentId: p.id,
    orderId: p.order_id,
    eventType: 'webhook',
    from: p.status,
    to: raise ? (newStatus as string) : null,
    provider: input.provider,
    payload: input.rawPayload,
    details: {
      flavour: 'refund',
      refundId: r.refundId,
      refundStatus: r.status,
      reportedAmount: r.amount ?? null,
      absorbedClaimId: s.absorbedClaimId,
      ...(completed && s.heldOpenClaimIdUnverified
        ? { heldUnaccountedRefund: true, reason: 'open_claim_id_unverified' }
        : completed && s.heldUnaccountedEvent
          ? { heldUnaccountedRefund: true, reason: 'refund_amount_not_reported' }
          : completed && s.heldProvenanceUnknown
            ? { heldUnaccountedRefund: true, reason: 'refund_provenance_unknown' }
            : {}),
    },
    now,
  });
  indexEntity(db, input.storeId, 'refund', `${input.provider}:${r.refundId}`, now);
  if (completed && s.heldOpenClaimIdUnverified)
    alerts.push({
      kind: 'held_open_claim_id_unverified',
      paymentId: p.id,
      orderId: p.order_id,
      body: `Order ${o.order_number}: ${input.provider} reported refund ${r.refundId} (${r.amount ?? '?'} piastres) as completed with an id this system has not seen, while a refund sent from here is still open on the payment. NOT booked. Match it to the claim, or book it by hand.`,
    });
  else if (completed && s.heldUnaccountedEvent)
    alerts.push({
      kind: 'held_unaccounted',
      paymentId: p.id,
      orderId: p.order_id,
      body: `Order ${o.order_number}: the provider reported refund ${r.refundId} as completed without a usable amount, so the refunded total was NOT raised. Check the provider dashboard.`,
    });
  else if (completed && s.heldProvenanceUnknown)
    alerts.push({
      kind: 'held_provenance_unknown',
      paymentId: p.id,
      orderId: p.order_id,
      body: `Order ${o.order_number}: refund ${r.refundId} (${r.amount ?? '?'} piastres) was NOT added: this payment predates the per-refund ledger. Check the provider dashboard.`,
    });
  const result = finish('applied', `refund:${r.status}`);
  return lateRefund ? { ...result, lateRefund } : result;
}

// ---- InstaPay (manual transfer) -------------------------------------------------------------------------------------

/** The merchant confirms the transfer arrived: exactly once; a second tap is a no-op. */
export function confirmInstapay(
  db: SyncSql,
  a: {
    storeId: string;
    orderId: string;
    actorUserId: string | null;
    proofSubmitted: boolean;
    now?: number;
  }
): { changed: boolean; orderId: string; status: string; approvedReceiptIds?: string[] } {
  const now = a.now ?? Date.now();
  return db.transactionSync(() => {
    const o = loadOrder(db, a.storeId, a.orderId);
    // a receipt the shopper submitted on this DO is proof too (INSTAPAY-DO-1), whatever the caller passed
    ensureReceiptSchema(db);
    const hasReceipt =
      (db.all(
        "SELECT COUNT(*) AS c FROM instapay_order_receipts WHERE store_id = ? AND order_id = ? AND status = 'submitted'",
        [a.storeId, a.orderId]
      )[0].c as number) > 0;
    const proofSubmitted = a.proofSubmitted || hasReceipt;
    if (o.status !== AWAITING_PAYMENT_CONFIRMATION) {
      const done = db.all(
        "SELECT 1 AS x FROM payments WHERE order_id = ? AND provider = 'instapay' AND status = 'completed'",
        [o.id]
      )[0];
      if (done && o.status !== 'cancelled' && o.status !== 'refunded')
        return { changed: false, orderId: o.id, status: o.status };
      if (o.status === 'cancelled')
        throw err(
          'INSTAPAY_ORDER_CANCELLED',
          'This order was cancelled (the confirmation window may have expired)'
        );
      throw err('INSTAPAY_NOT_AWAITING', 'This order is not waiting for an InstaPay confirmation');
    }
    const pay = db.all(
      "SELECT id, amount, metadata FROM payments WHERE order_id = ? AND provider = 'instapay' AND status = 'pending' ORDER BY created_at DESC LIMIT 1",
      [o.id]
    )[0];
    if (!pay) throw err('INSTAPAY_NOT_AWAITING', 'No pending InstaPay payment');
    const exp = o.payment_confirmation_expires_at;
    if (exp !== null && exp <= now && !proofSubmitted)
      throw err(
        'INSTAPAY_CONFIRMATION_EXPIRED',
        'The confirmation window for this order has expired'
      );
    const claimed = db.run(
      "UPDATE orders SET status = 'confirmed', payment_status = 'paid', updated_at = ? WHERE id = ? AND store_id = ? AND status = ?",
      [now, o.id, a.storeId, AWAITING_PAYMENT_CONFIRMATION]
    );
    if (claimed.changes < 1)
      throw err('INSTAPAY_NOT_AWAITING', 'The order changed while confirming');
    db.run(
      "UPDATE payments SET status = 'completed', paid_at = ?, metadata = ?, updated_at = ? WHERE id = ?",
      [
        now,
        JSON.stringify({
          ...parse(pay.metadata),
          confirmedVia: 'merchant_instapay_confirm',
          confirmedBy: a.actorUserId,
          confirmedAt: new Date(now).toISOString(),
        }),
        now,
        pay.id,
      ]
    );
    addOrderEvent(
      db,
      a.storeId,
      o.id,
      AWAITING_PAYMENT_CONFIRMATION,
      'confirmed',
      { via: 'instapay_confirm', amountMinor: pay.amount },
      now,
      a.actorUserId
    );
    addPaymentEvent(db, {
      storeId: a.storeId,
      paymentId: pay.id as string,
      orderId: o.id,
      eventType: 'admin_action',
      from: 'pending',
      to: 'completed',
      provider: 'instapay',
      userId: a.actorUserId,
      details: { reason: 'merchant_confirmed_instapay_transfer', amountMinor: pay.amount },
      now,
    });
    // the merchant's confirm IS the approval of the shopper's submitted receipts, in this same section
    const approvedReceiptIds = approveSubmittedReceipts(db, {
      storeId: a.storeId,
      orderId: o.id,
      actorId: a.actorUserId,
      now,
    });
    // INSTAPAY-RECEIPT-AT-PAYMENT-1: the money is confirmed, so the sale's RCT- serial is allocated NOW, in this same section, by the
    // same tolerant issue the COD paths use (a failure is rolled back alone, never aborts the confirmation, and is alerted; the
    // hourly receipt repair completes it). An order that already holds a number (placed before the ruling) gets that one back.
    const r = issueCodReceiptTolerant(db, a.storeId, o.id, o.order_number as string, now);
    if (r.status === 'pending')
      queueMoneyAlert({
        kind: 'instapay_receipt_pending',
        orderId: o.id,
        body: `Order ${o.order_number as string}: the InstaPay transfer was confirmed but its receipt number was not issued (${r.error ?? 'unknown'}). The hourly repair retries it.`,
        context: { error: r.error },
      });
    return { changed: true, orderId: o.id, status: 'confirmed', approvedReceiptIds };
  });
}

/** Cancel one awaiting order whose hold ran out (stock and coupon come back through the cancel path); safe against a concurrent confirm. */
export function expireInstapay(
  db: SyncSql,
  a: { storeId: string; orderId: string; proofSubmitted: boolean; now?: number }
): 'expired' | 'skipped' {
  const now = a.now ?? Date.now();
  return db.transactionSync(() => {
    const o = db.all(
      'SELECT id, status, payment_confirmation_expires_at AS exp FROM orders WHERE id = ? AND store_id = ? AND deleted_at IS NULL',
      [a.orderId, a.storeId]
    )[0];
    if (
      !o ||
      o.status !== AWAITING_PAYMENT_CONFIRMATION ||
      o.exp === null ||
      (o.exp as number) > now ||
      a.proofSubmitted
    )
      return 'skipped';
    cancelOrder(db, { storeId: a.storeId, orderId: a.orderId, now });
    db.run(
      "UPDATE orders SET notes = coalesce(notes || char(10), '') || '[auto-cancelled: InstaPay confirmation window expired]' WHERE id = ? AND store_id = ?",
      [a.orderId, a.storeId]
    );
    const pay = db.all(
      "SELECT id FROM payments WHERE order_id = ? AND provider = 'instapay' AND status = 'pending' ORDER BY created_at DESC LIMIT 1",
      [a.orderId]
    )[0];
    if (pay) {
      db.run("UPDATE payments SET status = 'expired', updated_at = ? WHERE id = ?", [now, pay.id]);
      addPaymentEvent(db, {
        storeId: a.storeId,
        paymentId: pay.id as string,
        orderId: a.orderId,
        eventType: 'status_change',
        from: 'pending',
        to: 'expired',
        provider: 'instapay',
        details: { reason: 'instapay_confirmation_window_expired' },
        now,
      });
    }
    return 'expired';
  });
}

/**
 * Operator action for a held refund webhook (Kashier: the webhook's id may differ from the id the refund API answered
 * with): "this provider refund IS that claim's refund". Moves no money; consumes the claim, records the provider id as seen,
 * audits the operator. Refuses a claim that did not execute or is already closed. Replay-safe.
 */
export function matchRefundToClaim(
  db: SyncSql,
  a: {
    storeId: string;
    claimId: string;
    providerRefundId: string;
    actorUserId: string;
    /** The order the operator matched from (the route's :orderId): a claim of another order is not found. */
    orderId?: string;
    now?: number;
  }
): 'matched' | 'already_matched' {
  need(a.providerRefundId, 'providerRefundId');
  need(a.actorUserId, 'actorUserId');
  const now = a.now ?? Date.now();
  return db.transactionSync(() => {
    const claim = findClaim(db, a.storeId, a.claimId);
    const p = loadPayment(db, a.storeId, claim.paymentId);
    if (a.orderId !== undefined && p.order_id !== a.orderId)
      throw err('CLAIM_NOT_FOUND', 'no such refund claim on this order', 404);
    const has = (type: string) =>
      db.all(
        "SELECT 1 AS x FROM payment_events WHERE payment_id = ? AND event_type = ? AND json_extract(details, '$.claimId') = ?",
        [p.id, type, a.claimId]
      ).length > 0;
    // a match made by amount only: the operator saw in the provider dashboard that it IS this refund, nothing is held back any more
    const unproven = heldRefunds(db, a.storeId, p.order_id).find(h => h.claimId === a.claimId);
    if (unproven) {
      if (unproven.refundId !== a.providerRefundId)
        throw err('CLAIM_CLOSED', `claim is matched with refund ${unproven.refundId}`, 409);
      addPaymentEvent(db, {
        storeId: a.storeId,
        paymentId: p.id,
        orderId: p.order_id,
        eventType: REFUND_RECONCILED_EVENT,
        provider: p.provider,
        userId: a.actorUserId,
        details: { claimId: a.claimId, reason: MATCH_CONFIRMED, refundId: unproven.refundId },
        now,
      });
      return 'matched';
    }
    if (has(REFUND_ABSORBED_EVENT)) return 'already_matched';
    if (!has(REFUND_EXECUTED_EVENT))
      throw err('CLAIM_NOT_EXECUTED', 'claim has no executed refund to match', 409);
    if (
      has(REFUND_RELEASED_EVENT) ||
      has(REFUND_INDETERMINATE_EVENT) ||
      has(REFUND_RECONCILED_EVENT)
    )
      throw err('CLAIM_CLOSED', 'claim is already closed', 409);
    // the id must be one a provider webhook delivered and we HELD on this payment, and not yet accounted: a typo must not
    // pre-mark a future real refund as seen
    if (readAccountedRefundEventIds(parse(p.metadata)).includes(a.providerRefundId))
      throw err('REFUND_ID_ACCOUNTED', 'that refund id is already accounted', 409);
    const held = db.all(
      "SELECT 1 AS x FROM payment_events WHERE payment_id = ? AND event_type = 'webhook' AND json_extract(details, '$.flavour') = 'refund' AND json_extract(details, '$.refundId') = ? AND json_extract(details, '$.heldUnaccountedRefund') = 1",
      [p.id, a.providerRefundId]
    );
    if (held.length === 0)
      throw err('NO_HELD_WEBHOOK', 'no held webhook for that refund id on this payment', 409);
    // the held webhook's amount, when it reported one, must equal the claim's (a 500 matched to a 2000 claim would mark the
    // 500 accounted without ever adding it)
    const reported = db.all(
      "SELECT json_extract(details, '$.reportedAmount') AS a FROM payment_events WHERE payment_id = ? AND event_type = 'webhook' AND json_extract(details, '$.refundId') = ? AND json_extract(details, '$.heldUnaccountedRefund') = 1 ORDER BY created_at DESC LIMIT 1",
      [p.id, a.providerRefundId]
    )[0]?.a;
    if (typeof reported === 'number' && reported !== claim.amount)
      throw err('AMOUNT_MISMATCH', 'the held webhook amount does not equal the claim amount', 409);
    addPaymentEvent(db, {
      storeId: a.storeId,
      paymentId: p.id,
      orderId: p.order_id,
      eventType: REFUND_ABSORBED_EVENT,
      provider: p.provider,
      userId: a.actorUserId,
      details: {
        claimId: a.claimId,
        refundId: a.providerRefundId,
        matchedBy: a.actorUserId,
        via: 'operator_match',
      },
      now,
    });
    const meta = parse(p.metadata);
    db.run('UPDATE payments SET metadata = ?, updated_at = ? WHERE id = ?', [
      JSON.stringify({
        ...meta,
        [REFUND_EVENT_IDS_KEY]: appendRefundEventId(meta, a.providerRefundId),
        [REFUND_STATUS_BY_ID_KEY]: recordRefundStatus(meta, a.providerRefundId, 'completed'),
      }),
      now,
      p.id,
    ]);
    return 'matched';
  });
}

/**
 * Record a refund the merchant made OUTSIDE the platform (InstaPay: sent from their bank app) against the order's confirmed
 * InstaPay payment, in ONE section (Ruling NZ-MONEY-6; the Postgres twin is InstapayService.recordRefund under a row lock).
 * Idempotent on `referenceKey` (the normalised bank reference): a replay answers `duplicate: true` and writes nothing.
 * Refuses: no confirmed InstaPay payment (409), nothing left to refund (409), an amount above what is left (400).
 * A full refund flips `orders.payment_status` to refunded; the ORDER status flip (stock / coupon / loyalty effects) is the
 * caller's next step (OrderService.updateStatus), resumable: a replay of a full refund on an order not yet `refunded`
 * tells the caller to run it.
 */
/** The order-level key of a merchant-recorded InstaPay refund (DO marker and GL entry share it). */
const instapayRefundKey = (referenceKey: string): string => `instapay:${referenceKey}`;

export function recordInstapayRefund(
  db: SyncSql,
  a: {
    storeId: string;
    orderId: string;
    referenceKey: string;
    amountMinor: number;
    record: Record<string, unknown>;
    actorUserId: string | null;
    now?: number;
  }
): {
  duplicate: boolean;
  full: boolean;
  paymentId: string;
  fromStatus: string;
  status: string;
  refundedAmount: number;
  orderStatus: string;
} {
  need(a.orderId, 'orderId');
  need(a.referenceKey, 'referenceKey');
  if (!Number.isInteger(a.amountMinor) || a.amountMinor < 1)
    throw err('INVALID_REFUND_AMOUNT', 'amountMinor', 400);
  const now = a.now ?? Date.now();
  return db.transactionSync(() => {
    const order = loadOrder(db, a.storeId, a.orderId);
    const row = db.all(
      `SELECT id FROM payments WHERE order_id = ? AND provider = 'instapay'
         AND status IN ('completed', 'partially_refunded', 'refunded') ORDER BY created_at DESC LIMIT 1`,
      [a.orderId]
    )[0];
    if (!row) throw err('NO_INSTAPAY_PAYMENT', 'This order has no confirmed InstaPay payment', 409);
    const p = loadPayment(db, a.storeId, row.id as string);
    const meta = parse(p.metadata);
    const refunds = Array.isArray(meta.refunds)
      ? (meta.refunds as Array<Record<string, unknown>>)
      : [];
    if (refunds.some(r => r.referenceKey === a.referenceKey))
      return {
        duplicate: true,
        full: p.status === 'refunded' && !otherPaymentHolds(db, a.storeId, p),
        paymentId: p.id,
        fromStatus: p.status,
        status: p.status,
        refundedAmount: p.refunded_amount,
        orderStatus: order.status,
      };
    const remaining = p.amount - p.refunded_amount;
    if (remaining <= 0) throw err('ALREADY_REFUNDED', 'This payment is fully refunded', 409);
    if (a.amountMinor > remaining)
      throw err('INVALID_REFUND_AMOUNT', `Refund must be between 1 and ${remaining} piastres`, 400);
    // #624: one refundable balance across every channel (a store credit already given counts)
    assertRefundable(db, a.storeId, a.orderId, a.amountMinor);
    const status = a.amountMinor === remaining ? 'refunded' : 'partially_refunded';
    const full = status === 'refunded' && !otherPaymentHolds(db, a.storeId, p);
    db.run(
      'UPDATE payments SET status = ?, refunded_amount = refunded_amount + ?, metadata = ?, updated_at = ? WHERE id = ?',
      [
        status,
        a.amountMinor,
        JSON.stringify({
          ...meta,
          refunds: [...refunds, { ...a.record, referenceKey: a.referenceKey }],
        }),
        now,
        p.id,
      ]
    );
    if (full)
      db.run(
        "UPDATE orders SET payment_status = 'refunded', updated_at = ? WHERE id = ? AND store_id = ?",
        [now, a.orderId, a.storeId]
      );
    // #629: a PARTIAL InstaPay refund is booked on the order like a gateway partial (completeRefund): the amount-only
    // marker, in this same section as the payment write, keyed on the bank reference (a replay above never reaches here).
    // The merchant already sent the money (an external fact): recorded in full, a state or ceiling problem is `review`.
    // The full refund keeps its own path (the caller flips the order to `refunded`, which runs the whole reversal).
    if (!full)
      refundOrder(db, {
        storeId: a.storeId,
        orderId: a.orderId,
        amount: a.amountMinor,
        refundKey: instapayRefundKey(a.referenceKey),
        external: true,
        now,
      });
    addPaymentEvent(db, {
      storeId: a.storeId,
      paymentId: p.id,
      orderId: a.orderId,
      eventType: 'refund',
      from: p.status,
      to: status,
      provider: 'instapay',
      details: {
        reason: 'merchant_recorded_instapay_refund',
        amountMinor: a.amountMinor,
        reference: a.record.reference ?? null,
      },
      userId: a.actorUserId,
      now,
    });
    return {
      duplicate: false,
      full,
      paymentId: p.id,
      fromStatus: p.status,
      status,
      refundedAmount: p.refunded_amount + a.amountMinor,
      orderStatus: order.status,
    };
  });
}

/**
 * A refund the merchant made OUTSIDE a payment provider (cash handed back, an InstaPay or bank transfer), recorded when
 * they mark the order refunded (ruling MONEYB-5). Port of OrderService.recordManualRefund, which wrote through Prisma
 * and so could not run on a Durable Object store at all. #624: what is recorded is bounded by the order's ONE refundable
 * balance, so money already given back as store credit, a wallet give-back or another refund is not recorded twice:
 * each captured payment is marked refunded for what is left on it, up to what is left on the order. A replay finds no
 * captured payment left and writes nothing.
 */
export function recordManualRefund(
  db: SyncSql,
  a: {
    storeId: string;
    orderId: string;
    method: string;
    reference: string | null;
    actorUserId: string | null;
    now?: number;
  }
): { recorded: number; payments: number } {
  need(a.orderId, 'orderId');
  const now = a.now ?? Date.now();
  return db.transactionSync(() => {
    loadOrder(db, a.storeId, a.orderId);
    const rows = db.all(
      `SELECT p.id FROM payments p JOIN orders o ON o.id = p.order_id
        WHERE o.store_id = ? AND p.order_id = ? AND p.status IN ('completed', 'partially_refunded')
          AND COALESCE(json_extract(p.metadata, '$.cancelReason'), '') <> 'switched_to_cash'
        ORDER BY p.created_at, p.id`,
      [a.storeId, a.orderId]
    );
    let left = Math.max(0, availableToRefund(db, a.storeId, a.orderId));
    // read before the loop: recording on a payment lowers what its hold can still cover
    const held = new Map(
      rows.map(r => [r.id, heldBack(db, a.storeId, a.orderId, r.id as string)] as const)
    );
    let recorded = 0;
    for (const r of rows) {
      const p = loadPayment(db, a.storeId, r.id as string);
      const amount = Math.min(
        Math.max(0, p.amount - p.refunded_amount - (held.get(p.id) ?? 0)),
        left
      );
      left -= amount;
      recorded += amount;
      const meta = parse(p.metadata);
      db.run(
        "UPDATE payments SET status = 'refunded', refunded_amount = refunded_amount + ?, metadata = ?, updated_at = ? WHERE id = ?",
        [
          amount,
          JSON.stringify({
            ...meta,
            refundMethod: a.method,
            refundReference: a.reference,
            refundRecordedBy: a.actorUserId,
            refundRecordedAt: new Date(now).toISOString(),
            refundSource: 'manual_record',
            ...(amount < p.amount - p.refunded_amount
              ? { refundCoveredElsewhere: p.amount - p.refunded_amount - amount }
              : {}),
          }),
          now,
          p.id,
        ]
      );
      addPaymentEvent(db, {
        storeId: a.storeId,
        paymentId: p.id,
        orderId: a.orderId,
        eventType: 'status_change',
        from: p.status,
        to: 'refunded',
        provider: p.provider,
        details: { reason: 'manual_refund_recorded', method: a.method, amountMinor: amount },
        userId: a.actorUserId,
        now,
      });
    }
    if (rows.length > 0)
      db.run(
        "UPDATE orders SET payment_status = 'refunded', updated_at = ? WHERE id = ? AND store_id = ?",
        [now, a.orderId, a.storeId]
      );
    // REFUND-AFTER-DISCARD-1217: the books job may have reversed the sale before the merchant said how the money went back; move
    // it to the account it left (posts nothing while the sale still stands). A books failure never undoes the recorded refund.
    if (recorded > 0)
      try {
        db.transactionSync(() =>
          settleRefundTender(db, { storeId: a.storeId, orderId: a.orderId, now })
        );
      } catch (e) {
        queueMoneyAlert({
          kind: 'refund_tender_not_booked',
          orderId: a.orderId,
          body: `Order ${a.orderId}: the refund recorded by the merchant (${recorded} piastres) could not be moved to its account in the books. A person should check this order's entries.`,
          context: { method: a.method, code: e instanceof MoneyError ? e.code : 'UNKNOWN' },
        });
      }
    return { recorded, payments: rows.length };
  });
}
