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

// pq-allow(unused-export): the declared parameter type of buildStatusTimeline
export interface StatusEventInput {
  fromStatus: string | null;
  toStatus: string;
  createdAt: Date;
}

// pq-allow(unused-export): the declared parameter type of buildStatusTimeline
export interface StatusAuditInput {
  action: string;
  createdAt: Date;
  details: unknown;
  actorName?: string;
}

// pq-allow(unused-export): the declared return type of buildStatusTimeline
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

/** The audit row's actor lends its name when it sits within this window of the event. */
const ACTOR_MATCH_MS = 60_000;

/** The audit action the assistant and MCP status tools write (underscore, not the route's `order.status.updated`). */
const TOOL_STATUS_AUDIT_ACTION = 'order.status_updated';
/** A full refund through the provider ends in a `refunded` OrderEvent; a partial amount or a queued refund does not. */
const PROVIDER_REFUND_AUDIT_ACTION = 'order.refund_via_provider';

interface StatusAuditKind {
  /** The status the row names; undefined = it does not say. */
  status: string | undefined;
  /** A row that names no status may still pair with the event just before it (the assistant's tool rows). */
  anyIfUnknown: boolean;
  /** The row lends the name of whoever did it but is its own line (a shipment booking): it is not a duplicate of the event. */
  keepRow?: boolean;
}

/** The merchant's Ship button and the assistant's booking tool name the status the booking moves the order to (new rows only). */
const BOOKING_AUDIT_ACTION = 'shipment.booked';

/** Whether an audit row records a status change, and which one. Null = not a status audit. */
function statusAuditOf(action: string, details: unknown): StatusAuditKind | null {
  const d = (details && typeof details === 'object' ? details : {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
  if (action === STATUS_AUDIT_ACTION)
    return { status: str(d.newStatus ?? d.toStatus), anyIfUnknown: false };
  if (action === TOOL_STATUS_AUDIT_ACTION)
    return { status: str(d.toStatus ?? d.newStatus), anyIfUnknown: true };
  if (action === PROVIDER_REFUND_AUDIT_ACTION) return { status: 'refunded', anyIfUnknown: false };
  if (action === BOOKING_AUDIT_ACTION) {
    // a row stored before it named a status lends nothing: a name is never guessed for an old row
    const to = str(d.toStatus);
    return to ? { status: to, anyIfUnknown: false, keepRow: true } : null;
  }
  const named = action.startsWith('order.') ? action.slice('order.'.length) : '';
  // `order.cancelled` from the assistant / MCP names its status in the action; the assistant's own rows carry none at all.
  return REAL_STATUSES.has(named) ? { status: named, anyIfUnknown: false } : null;
}

/**
 * ONE one-to-one pairing of status audit rows with the OrderEvents they record, computed once over every row and used for both the
 * actor names and the dropping of duplicates (a row pairs with at most one event, an event with at most one row):
 *  (a) rows that NAME a status pair first, only with an event of that same status, nearest in time first;
 *  (b) then rows that do not (the assistant's own rows carry `via` and `conversationId` only) pair only with an event AT OR BEFORE
 *      the row, nearest first: the row is written after the change it records, so an event that lands just after it is somebody
 *      else's (a carrier marking the parcel delivered seconds after the assistant shipped it never takes the assistant's name).
 * Both within ACTOR_MATCH_MS.
 */
function pairStatusAudits<A extends { action: string; details: unknown; createdAt: Date }>(
  audits: A[],
  events: StatusEventInput[]
): Map<StatusEventInput, A> {
  const byEvent = new Map<StatusEventInput, A>();
  const used = new Set<A>();
  const real = events.filter(e => REAL_STATUSES.has(e.toStatus));
  const pass = (fits: (s: StatusAuditKind, a: A, e: StatusEventInput) => boolean): void => {
    const pairs: Array<{ a: A; e: StatusEventInput; gap: number }> = [];
    for (const a of audits) {
      if (used.has(a)) continue;
      const s = statusAuditOf(a.action, a.details);
      if (!s) continue;
      for (const e of real) {
        if (byEvent.has(e)) continue;
        const gap = Math.abs(a.createdAt.getTime() - e.createdAt.getTime());
        if (gap <= ACTOR_MATCH_MS && fits(s, a, e)) pairs.push({ a, e, gap });
      }
    }
    pairs.sort((x, y) => x.gap - y.gap);
    for (const p of pairs) {
      if (byEvent.has(p.e) || used.has(p.a)) continue;
      byEvent.set(p.e, p.a);
      used.add(p.a);
    }
  };
  pass((s, _a, e) => s.status !== undefined && s.status === e.toStatus);
  pass(
    (s, a, e) =>
      s.status === undefined && s.anyIfUnknown && e.createdAt.getTime() <= a.createdAt.getTime()
  );
  return byEvent;
}

/**
 * The status rows of the timeline plus the audit rows they cover. An audit row that records a status change (`order.<status>`, the
 * route's `order.status.updated`, the tools' `order.status_updated`, a full provider money-back) is the SAME change as the
 * `OrderEvent` `OrderService.updateStatus` appended: the timeline shows the event, the audit row is `covered` (drop it) and lends
 * its actor's name to the event. Two partial refunds are not statuses and never pair; a partial or queued provider refund has no
 * `refunded` event beside it, so it stays.
 */
export function buildStatusTimeline<A extends StatusAuditInput>(
  events: StatusEventInput[],
  audits: A[],
  showActors: boolean
): { rows: StatusTimelineRow[]; covered: Set<A> } {
  const paired = pairStatusAudits(audits, events);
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
    const name = showActors ? paired.get(e)?.actorName : undefined;
    if (name) row.actorName = name;
    rows.push(row);
  }
  const covered = new Set<A>();
  for (const a of paired.values()) if (!statusAuditOf(a.action, a.details)?.keepRow) covered.add(a);
  return { rows, covered };
}
