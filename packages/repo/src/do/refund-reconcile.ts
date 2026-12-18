import type { SyncSql } from './sync-sql';
import { heldBack, heldRefunds, refundableBalance } from './refundable';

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
 *
 * Bounded but never blind: one night scans at most REFUND_SWEEP_CAP orders. The keyset cursor persists in `do_flags`
 * (`refund_over_cursor:<store>:<lastOrderId>`; the id lives in the NAME because `do_flags.value` is an INTEGER column), the
 * next night resumes after it, and the cursor wraps to the start once a pass reaches the end, so a store with more
 * refund-bearing orders than the cap is still covered, tail included, over a few nights. A reported flag is only cleared with
 * PROOF: the order is recomputed and no longer overshoots (an unscanned order, or one that errors, keeps its flag).
 */
const FLAG = 'refund_over_reported:';
const CURSOR = 'refund_over_cursor:';
const HELD_FLAG = 'refund_held_reported:';
const HELD_ALERT_AFTER_MS = 24 * 3600_000;
const REFUND_SWEEP_CAP = 2000;
const PAGE = 500;

interface RefundOverFinding {
  orderId: string;
  orderNumber: string;
  level: 'payment' | 'order';
  overMinor: number;
  chargedMinor: number;
  refundedMinor: number;
}
interface RefundSweepResult {
  scanned: number;
  found: number;
  unchanged: number;
  changed: RefundOverFinding[];
  /** refunds held back without proof for a day or longer (`heldRefunds`), each returned once */
  held: Array<{ orderNumber: string; claimedMinor: number; confirmedMinor: number }>;
  errors: string[];
  /** true = this night stopped at the cap and tomorrow resumes after the saved cursor; false = the pass reached the end and wrapped. */
  capped: boolean;
}

const n = (v: unknown): number => (typeof v === 'number' ? v : Number(v ?? 0)) || 0;

function flagGet(db: SyncSql, name: string): number | null {
  const r = db.all('SELECT value FROM do_flags WHERE name = ?', [name])[0];
  return r ? n(r.value) : null;
}

function cursorGet(db: SyncSql, storeId: string): string {
  const prefix = `${CURSOR}${storeId}:`;
  const r = db.all('SELECT name FROM do_flags WHERE substr(name, 1, ?1) = ?2 LIMIT 1', [
    prefix.length,
    prefix,
  ])[0];
  return r ? String(r.name).slice(prefix.length) : '';
}

function cursorSet(db: SyncSql, storeId: string, orderId: string): void {
  const prefix = `${CURSOR}${storeId}:`;
  db.run('DELETE FROM do_flags WHERE substr(name, 1, ?1) = ?2', [prefix.length, prefix]);
  if (orderId !== '')
    db.run('INSERT INTO do_flags (name, value) VALUES (?, 1)', [prefix + orderId]);
}

/** One order's overshoot, read only. Payment figures sum PER payment (each refund against its own charge); `paid` is the all-channel balance. */
function orderOvershoot(db: SyncSql, storeId: string, orderId: string) {
  const pays = db.all(
    `SELECT p.id AS id, p.amount AS amount, p.refunded_amount AS refunded,
            COALESCE(json_extract(p.metadata, '$.refundExcessMinor'), 0) AS excess
       FROM payments p WHERE p.order_id = ?1
        AND COALESCE(json_extract(p.metadata, '$.cancelReason'), '') <> 'switched_to_cash'`,
    [orderId]
  );
  let payOver = 0;
  let payCharged = 0;
  let payRefunded = 0;
  for (const p of pays) {
    const over = Math.max(n(p.refunded) - n(p.amount), n(p.excess));
    payOver += over;
    payCharged += n(p.amount);
    payRefunded += Math.min(n(p.refunded), n(p.amount)) + over;
  }
  const b = refundableBalance(db, storeId, orderId);
  const orderOver = Math.max(0, -b.refundable);
  return {
    payOver,
    payCharged,
    payRefunded,
    orderOver,
    paid: b.paid,
    over: Math.max(payOver, orderOver),
  };
}

export function refundOverchargeSweepOp(
  db: SyncSql,
  storeId: string,
  now: number = Date.now(),
  opts: { cap?: number } = {}
): RefundSweepResult {
  const cap = Math.max(1, Math.min(REFUND_SWEEP_CAP, Math.floor(opts.cap ?? REFUND_SWEEP_CAP)));
  const out: RefundSweepResult = {
    scanned: 0,
    found: 0,
    unchanged: 0,
    changed: [],
    held: [],
    errors: [],
    capped: false,
  };
  const seenOver = new Set<string>();
  let after = '';
  try {
    after = cursorGet(db, storeId);
  } catch (e) {
    out.errors.push(`cursor: ${(e as Error).message}`);
  }
  let reachedEnd = false;
  while (out.scanned < cap) {
    const limit = Math.min(PAGE, cap - out.scanned);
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
        [storeId, after, limit]
      );
    } catch (e) {
      out.errors.push(`scan: ${(e as Error).message}`);
      break;
    }
    for (const o of page) {
      const orderId = String(o.id);
      after = orderId;
      out.scanned++;
      try {
        for (const h of heldBack(db, storeId, orderId) > 0
          ? heldRefunds(db, storeId, orderId)
          : []) {
          if (
            now - h.matchedAt < HELD_ALERT_AFTER_MS ||
            flagGet(db, HELD_FLAG + h.claimId) !== null
          )
            continue;
          db.run('INSERT INTO do_flags (name, value) VALUES (?, ?)', [
            HELD_FLAG + h.claimId,
            h.claimed,
          ]);
          out.held.push({
            orderNumber: String(o.order_number ?? ''),
            claimedMinor: h.claimed,
            confirmedMinor: h.confirmed,
          });
        }
        const ov = orderOvershoot(db, storeId, orderId);
        const over = ov.over;
        if (over <= 0) continue;
        out.found++;
        seenOver.add(orderId);
        const payLevel = ov.payOver >= ov.orderOver;
        const finding: RefundOverFinding = {
          orderId,
          orderNumber: String(o.order_number ?? ''),
          level: payLevel ? 'payment' : 'order',
          overMinor: over,
          // payment level: per-payment sums (each payment's refunds against its own charge); order level: the all-channel
          // balance, where refunded = paid + over holds by the definition of refundable
          chargedMinor: payLevel ? ov.payCharged : ov.paid,
          refundedMinor: payLevel ? ov.payRefunded : ov.paid + over,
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
    if (page.length < limit) {
      reachedEnd = true;
      break;
    }
  }
  out.capped = !reachedEnd && out.scanned >= cap && out.errors.length === 0;
  // resume point: after a cap the next night continues past the last order scanned; a pass that reached the end wraps to the
  // start; a failed scan keeps the progress made (never rewinds, never skips an order that was not scanned)
  try {
    cursorSet(db, storeId, reachedEnd ? '' : after);
  } catch (e) {
    out.errors.push(`cursor-save: ${(e as Error).message}`);
  }
  // A reported overshoot is forgotten only with PROOF it is gone: the order (this store's) is recomputed and no longer
  // overshoots. A flag whose order was not scanned tonight (cap) or errors keeps its flag and is reported again if it changed.
  try {
    for (const f of db.all(`SELECT name FROM do_flags WHERE name LIKE ?`, [`${FLAG}%`])) {
      const orderId = String(f.name).slice(FLAG.length);
      if (seenOver.has(orderId)) continue;
      const mine = db.all('SELECT 1 AS x FROM orders WHERE id = ? AND store_id = ?', [
        orderId,
        storeId,
      ])[0];
      if (!mine) continue;
      try {
        if (orderOvershoot(db, storeId, orderId).over <= 0)
          db.run('DELETE FROM do_flags WHERE name = ?', [f.name]);
      } catch (e) {
        out.errors.push(`clear ${orderId}: ${(e as Error).message}`);
      }
    }
  } catch (e) {
    out.errors.push(`clear: ${(e as Error).message}`);
  }
  return out;
}
