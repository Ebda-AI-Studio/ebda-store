/**
 * The status rows of an order's timeline (first live Bosta order, 2026-12-14: the admin order page showed no
 * entries for confirm / ship / cancel).
 *
 * Every status change, from any writer (the merchant's button, a shipment booking, a carrier webhook, an expiry),
 * appends an `OrderEvent` in `OrderService.updateStatus`. The timeline used to read only the audit log, which just
 * the PUT status route writes (and with `previousStatus` / `newStatus` keys the timeline did not read), so a booking
 * left no row at all. The events are the source of truth; the route's audit row only lends its actor's name.
 */
import { VALID_ORDER_TRANSITIONS } from '../services/order-status-machine';

// pq-allow(unused-export): the declared parameter type of statusTimelineRows
export interface StatusEventInput {
  fromStatus: string | null;
  toStatus: string;
  createdAt: Date;
}

// pq-allow(unused-export): the declared parameter type of statusTimelineRows
export interface StatusAuditInput {
  action: string;
  createdAt: Date;
  details: unknown;
  actorName?: string;
}

// pq-allow(unused-export): the declared return type of statusTimelineRows
export interface StatusTimelineRow {
  at: string;
  source: 'order';
  kind: string;
  fromStatus?: string;
  toStatus?: string;
  actorName?: string;
}

/** The audit action the PUT status route writes; the timeline shows it through its OrderEvent instead. */
export const STATUS_AUDIT_ACTION = 'order.status.updated';

/** OrderEvent also holds bookkeeping markers (partial-return restore, coupon override): only real statuses are shown. */
const REAL_STATUSES = new Set<string>(Object.keys(VALID_ORDER_TRANSITIONS));

/** The audit row's actor lends its name when it names the same new status within this window of the event. */
const ACTOR_MATCH_MS = 60_000;

export function statusTimelineRows(
  events: StatusEventInput[],
  audits: StatusAuditInput[],
  showActors: boolean
): StatusTimelineRow[] {
  const statusAudits = audits.filter(a => a.action === STATUS_AUDIT_ACTION && a.actorName);
  const rows: StatusTimelineRow[] = [];
  for (const e of events) {
    if (!REAL_STATUSES.has(e.toStatus)) continue;
    const row: StatusTimelineRow = {
      at: e.createdAt.toISOString(),
      source: 'order',
      kind: `order.${e.toStatus}`,
      toStatus: e.toStatus,
    };
    if (e.fromStatus) row.fromStatus = e.fromStatus;
    if (showActors) {
      const match = statusAudits.find(a => {
        const d = (a.details ?? {}) as Record<string, unknown>;
        return (
          (d.newStatus ?? d.toStatus) === e.toStatus &&
          Math.abs(a.createdAt.getTime() - e.createdAt.getTime()) <= ACTOR_MATCH_MS
        );
      });
      if (match?.actorName) row.actorName = match.actorName;
    }
    rows.push(row);
  }
  return rows;
}
