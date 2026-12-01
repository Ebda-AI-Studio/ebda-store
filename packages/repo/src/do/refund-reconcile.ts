import type { SyncSql } from './sync-sql';
import { refundableBalance } from './refundable';

/**
 * Nightly refund-over-charge reconcile (Ruling MONEY-FACT-STORE-1 follow-up, canon M13: record, clamp, alert, never abort).
 *
 * #1173 clamps `payments.refunded_amount` to the charge, so the column alone no longer shows a provider overshoot. This
 * sweep READS two things and reports an order whose refunds exceed what was charged:
 *   1. payment level: `refunded_amount > amount` (rows from before the clamp, any writer that skipped the cap) or the
 *      clamped-out excess #1173 kept in `metadata.refundExcessMinor`;
 *   2. order level, ALL channels: `refundableBalance(...).refundable < 0` (card + InstaPay + manual + store credit + wallet
 *      give-backs + manual return payouts beyond what was paid). The one refundable definition is reused, never copied.
 * It never edits `refunded_amount` and never touches the ledger (no journal entry; accounting on or off is irrelevant).
 *
 * Report-once-per-change: `do_flags.refund_over_reported:<orderId>` holds the last reported overshoot. A NEW or CHANGED
 * overshoot is recorded (one `refund_over_reconciled` payment event) and returned in `changed` (the job pages P1 for it);
 * an unchanged one is only counted in `unchanged` (digest line, no page); an overshoot that went back to 0 clears its flag so
 * a later one pages again. It never throws: a bad order row lands in `errors` and the pass continues.
 */
const FLAG = 'refund_over_reported:';
export const REFUND_SWEEP_CAP = 2000;
const PAGE = 500;

export interface RefundOverFinding {
  orderId: string;
  orderNumber: string;
  level: 'payment' | 'order';
  overMinor: number;
  chargedMinor: number;
  refundedMinor: number;
}
export interface RefundSweepResult {
  scanned: number;
  found: number;
  unchanged: number;
  changed: RefundOverFinding[];
  errors: string[];
  capped: boolean;
}

const n = (v: unknown): number => (typeof v === 'number' ? v : Number(v ?? 0)) || 0;

function flagGet(db: SyncSql, name: string): number | null {
  const r = db.all('SELECT value FROM do_flags WHERE name = ?', [name])[0];
  return r ? n(r.value) : null;
}

export function refundOverchargeSweepOp(
  db: SyncSql,
  storeId: string,
  now: number = Date.now()
): RefundSweepResult {
  const out: RefundSweepResult = {
    scanned: 0,
    found: 0,
    unchanged: 0,
    changed: [],
    errors: [],
    capped: false,
  };
  const seenOver = new Set<string>();
  let after = '';
  while (out.scanned < REFUND_SWEEP_CAP) {
    // every order that has ANY refund-bearing row, this store only, keyset-paged by id
    let page: Array<Record<string, unknown>> = [];
    try {
      page = db.all(
        `SELECT o.id AS id, o.order_number AS order_number FROM orders o
          WHERE o.store_id = ?1 AND o.id > ?2 AND (
            EXISTS (SELECT 1 FROM payments p WHERE p.order_id = o.id
                     AND (p.refunded_amount > 0 OR COALESCE(json_extract(p.metadata, '$.refundExcessMinor'), 0) > 0))
            OR EXISTS (SELECT 1 FROM wallet_transactions w WHERE w.store_id = o.store_id AND w.order_id = o.id
                        AND w.amount > 0 AND w.type IN ('refund_credit', 'order_payment_reversal'))
            OR EXISTS (SELECT 1 FROM returns r WHERE r.store_id = o.store_id AND r.order_id = o.id AND r.status = 'completed')
            OR EXISTS (SELECT 1 FROM order_events e WHERE e.store_id = o.store_id AND e.order_id = o.id
                        AND e.to_status IN ('partial_return_restored', 'partial_refund_recorded'))
          )
          ORDER BY o.id LIMIT ?3`,
        [storeId, after, PAGE]
      );
    } catch (e) {
      out.errors.push(`scan: ${(e as Error).message}`);
      break;
    }
    if (page.length === 0) break;
    for (const o of page) {
      const orderId = String(o.id);
      after = orderId;
      out.scanned++;
      try {
        const pays = db.all(
          `SELECT p.id AS id, p.amount AS amount, p.refunded_amount AS refunded,
                  COALESCE(json_extract(p.metadata, '$.refundExcessMinor'), 0) AS excess
             FROM payments p WHERE p.order_id = ?1`,
          [orderId]
        );
        const payOver = pays.reduce(
          (s, p) => s + Math.max(n(p.refunded) - n(p.amount), n(p.excess)),
          0
        );
        const b = refundableBalance(db, storeId, orderId);
        const orderOver = Math.max(0, -b.refundable);
        const over = Math.max(payOver, orderOver);
        if (over <= 0) continue;
        out.found++;
        seenOver.add(orderId);
        const finding: RefundOverFinding = {
          orderId,
          orderNumber: String(o.order_number ?? ''),
          level: payOver >= orderOver ? 'payment' : 'order',
          overMinor: over,
          chargedMinor: b.paid,
          refundedMinor: b.paid + over, // what the provider/channels report: the charge plus the overshoot
        };
        const previous = flagGet(db, FLAG + orderId);
        if (previous === over) {
          out.unchanged++;
          continue;
        }
        const pay = db.all(
          `SELECT p.id AS id, p.provider AS provider FROM payments p
            WHERE p.order_id = ?1 ORDER BY p.created_at DESC, p.id DESC LIMIT 1`,
          [orderId]
        )[0];
        if (pay)
          db.run(
            `INSERT INTO payment_events (id, payment_id, store_id, order_id, event_type, from_status, to_status, provider, provider_payload, details, triggered_by_user_id, occurred_at, created_at)
             VALUES (?, ?, ?, ?, 'refund_over_reconciled', NULL, NULL, ?, NULL, ?, NULL, ?, ?)`,
            [
              crypto.randomUUID(),
              pay.id,
              storeId,
              orderId,
              pay.provider ?? null,
              JSON.stringify({
                level: finding.level,
                chargedMinor: finding.chargedMinor,
                refundedMinor: finding.refundedMinor,
                overMinor: over,
                previousReportedMinor: previous,
              }),
              now,
              now,
            ]
          );
        db.run(
          `INSERT INTO do_flags (name, value) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value`,
          [FLAG + orderId, over]
        );
        out.changed.push(finding);
      } catch (e) {
        out.errors.push(`${orderId}: ${(e as Error).message}`);
      }
    }
    if (page.length < PAGE) break;
  }
  out.capped = out.scanned >= REFUND_SWEEP_CAP;
  // an overshoot that no longer exists clears its memory (only this store's orders; a capped pass cannot prove absence)
  if (!out.capped && out.errors.length === 0) {
    try {
      for (const f of db.all(`SELECT name FROM do_flags WHERE name LIKE ?`, [`${FLAG}%`])) {
        const orderId = String(f.name).slice(FLAG.length);
        if (seenOver.has(orderId)) continue;
        const mine = db.all('SELECT 1 AS x FROM orders WHERE id = ? AND store_id = ?', [
          orderId,
          storeId,
        ])[0];
        if (mine) db.run('DELETE FROM do_flags WHERE name = ?', [f.name]);
      }
    } catch (e) {
      out.errors.push(`clear: ${(e as Error).message}`);
    }
  }
  return out;
}
