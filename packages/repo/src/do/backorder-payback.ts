/**
 * "I paid this back" (REFUND-FIXES-1222 (2), ruling AP-5b amended): a cancelled line of a PAID order is owed to the customer until the
 * merchant says they sent it by hand. Recorded once per line, and only then booked as a refund (amount-only, key
 * `refund:payback:<lineId>`; the credit note and the journal follow through the usual `order/refunded` effects).
 *
 * What a line still owes is its share minus money given back since it was cancelled by another door (card refund with an amount,
 * "Refund part of the order"), oldest line first: in doubt it asks for less, never for a second payout. A completed return paid back
 * after the cancel is for other goods and is not counted against it.
 */
import { BACKORDER_CANCEL_MARKER } from './backorder-cancel';
import { refundOrder } from './refund';
import { availableToRefund, refundableBalance } from './refundable';
import { MoneyError, type SyncSql } from './sync-sql';

const METHODS = ['cash', 'bank_transfer'];
const keyOf = (lineId: string) => `refund:payback:${lineId}`;

export interface BackorderPayback {
  lineId: string;
  name: string;
  quantity: number;
  /** the line's share of the order, piastres */
  amount: number;
  /** what may still be recorded now; 0 once recorded */
  owed: number;
  paidBack: number | null;
  method: string | null;
  reference: string | null;
  /** recorded, but the books never got their entry: pressing again finishes it */
  unbooked: boolean;
}

interface Marker {
  refundKey: string;
  backorderLineId: string;
  refundAmount: number;
  booksWait?: boolean;
  refundedBefore?: number;
  items: Array<{ orderItemId: string; quantity: number }>;
}

interface Recorded {
  amount: number;
  method: string | null;
  payoutReference?: string | null;
}

const recordedOf = (db: SyncSql, storeId: string, orderId: string, lineId: string) => {
  const row = db.all(
    `SELECT metadata FROM order_events WHERE store_id = ?1 AND order_id = ?2 AND to_status = 'partial_refund_recorded'
        AND json_extract(metadata, '$.refundKey') = ?3`,
    [storeId, orderId, keyOf(lineId)]
  )[0];
  return row ? (JSON.parse(String(row.metadata)) as Recorded) : null;
};

/** The journal a recorded line should have and does not (only where the sale itself is in the books). */
const missingEntry = (db: SyncSql, storeId: string, orderId: string, lineId: string): boolean => {
  const has = (sourceId: string) =>
    db.all(
      `SELECT 1 AS x FROM journal_entries WHERE store_id = ?1 AND source = 'order' AND source_id = ?2`,
      [storeId, sourceId]
    ).length > 0;
  return has(orderId) && !has(`${orderId}:partial:${keyOf(lineId)}`);
};

export function backorderPaybacks(
  db: SyncSql,
  storeId: string,
  orderId: string
): { lines: BackorderPayback[]; closed: boolean } {
  const order = db.all('SELECT status FROM orders WHERE id = ?1 AND store_id = ?2', [
    orderId,
    storeId,
  ])[0];
  if (!order) throw new MoneyError('ORDER_NOT_FOUND', 'order not found', 404);
  const closed = order.status === 'cancelled' || order.status === 'refunded';
  const markers = db
    .all(
      `SELECT metadata, created_at FROM order_events WHERE store_id = ?1 AND order_id = ?2 AND to_status = ?3
        ORDER BY created_at, rowid`,
      [storeId, orderId, BACKORDER_CANCEL_MARKER]
    )
    .map(r => ({ ...(JSON.parse(String(r.metadata)) as Marker), at: Number(r.created_at) }))
    .filter(m => m.booksWait === true);
  if (!markers.length) return { lines: [], closed };

  const rows = markers.map(m => ({
    m,
    recorded: recordedOf(db, storeId, orderId, m.backorderLineId),
  }));
  const paybacks = rows.reduce((s, r) => s + (r.recorded?.amount ?? 0), 0);
  const returned = Number(
    db.all(
      `SELECT COALESCE(SUM(refund_amount), 0) AS s FROM returns
        WHERE store_id = ?1 AND order_id = ?2 AND status = 'completed' AND type <> 'exchange' AND refunded_at >= ?3`,
      [storeId, orderId, markers[0].at]
    )[0]?.s ?? 0
  );
  // money given back since the first cancel that is nobody's payback and nobody's return
  let other = Math.max(
    0,
    refundableBalance(db, storeId, orderId).refunded -
      (markers[0].refundedBefore ?? 0) -
      paybacks -
      returned
  );
  const rest = Math.max(0, availableToRefund(db, storeId, orderId));

  const lines = rows.map(({ m, recorded }): BackorderPayback => {
    const item = m.items[0];
    const name = db.all('SELECT product_name FROM order_items WHERE id = ?1 AND order_id = ?2', [
      item.orderItemId,
      orderId,
    ])[0]?.product_name;
    let owed = 0;
    if (!recorded) {
      const covered = Math.min(other, m.refundAmount);
      other -= covered;
      owed = closed ? 0 : Math.min(m.refundAmount - covered, rest);
    }
    return {
      lineId: m.backorderLineId,
      name: String(name ?? ''),
      quantity: item.quantity,
      amount: m.refundAmount,
      owed,
      paidBack: recorded?.amount ?? null,
      method: recorded?.method ?? null,
      reference: recorded?.payoutReference ?? null,
      unbooked: recorded !== null && missingEntry(db, storeId, orderId, m.backorderLineId),
    };
  });
  return { lines, closed };
}

export function recordBackorderPayback(
  db: SyncSql,
  a: {
    storeId: string;
    orderId: string;
    lineId: string;
    amount: number;
    method: string;
    reference: string | null;
    now?: number;
  }
): { amount: number; alreadyRecorded: boolean; refundKey: string } {
  const refundKey = keyOf(a.lineId);
  if (!METHODS.includes(a.method))
    throw new MoneyError('BAD_METHOD', 'method must be cash or bank_transfer', 400);
  if (!Number.isSafeInteger(a.amount) || a.amount < 1)
    throw new MoneyError('BAD_AMOUNT', 'amount must be a positive integer of piastres', 400);
  return db.transactionSync(() => {
    // recorded once: a second press changes nothing and answers the figure on the record
    const done = recordedOf(db, a.storeId, a.orderId, a.lineId);
    if (done) return { amount: done.amount, alreadyRecorded: true, refundKey };
    const { lines, closed } = backorderPaybacks(db, a.storeId, a.orderId);
    const line = lines.find(l => l.lineId === a.lineId);
    if (!line)
      throw new MoneyError('LINE_NOT_OWED', 'this line has no money waiting to be paid back', 409);
    if (closed)
      throw new MoneyError(
        'ORDER_ALREADY_REVERSED',
        'the order is already cancelled or refunded',
        409
      );
    if (a.amount > line.owed)
      throw new MoneyError('LINE_PAYBACK_TOO_HIGH', 'more than is still owed for this line', 409, {
        owed: line.owed,
      });
    // recorded once per line, so a lower figure would close it with money still owed
    if (a.amount < line.owed)
      throw new MoneyError(
        'LINE_PAYBACK_NOT_WHOLE',
        'record all that is still owed for this line',
        409,
        {
          owed: line.owed,
        }
      );
    refundOrder(db, {
      storeId: a.storeId,
      orderId: a.orderId,
      amount: a.amount,
      refundKey,
      method: a.method,
      now: a.now,
    });
    db.run(
      `UPDATE order_events SET metadata = json_set(metadata, '$.payoutReference', ?4)
        WHERE store_id = ?1 AND order_id = ?2 AND to_status = 'partial_refund_recorded'
          AND json_extract(metadata, '$.refundKey') = ?3`,
      [a.storeId, a.orderId, refundKey, a.reference]
    );
    return { amount: a.amount, alreadyRecorded: false, refundKey };
  });
}
