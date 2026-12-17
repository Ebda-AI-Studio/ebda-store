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

/** The audit action the assistant and MCP status tools write (underscore, not the route's `order.status.updated`). */
const TOOL_STATUS_AUDIT_ACTION = 'order.status_updated';
/** A full refund through the provider ends in a `refunded` OrderEvent; a partial amount or a queued refund does not. */
const PROVIDER_REFUND_AUDIT_ACTION = 'order.refund_via_provider';

/**
 * Whether an audit row records a status change, and which one. `status` undefined with `anyIfUnknown` = a tool row that does not
 * say (it matches the one event next to it); undefined without it = never matches (the route's row that names no status).
 * Null = not a status audit.
 */
function statusAuditOf(
  action: string,
  details: unknown
): { status: string | undefined; anyIfUnknown: boolean } | null {
  const d = (details && typeof details === 'object' ? details : {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
  if (action === STATUS_AUDIT_ACTION)
    return { status: str(d.newStatus ?? d.toStatus), anyIfUnknown: false };
  if (action === TOOL_STATUS_AUDIT_ACTION)
    return { status: str(d.toStatus ?? d.newStatus), anyIfUnknown: true };
  if (action === PROVIDER_REFUND_AUDIT_ACTION) return { status: 'refunded', anyIfUnknown: false };
  const named = action.startsWith('order.') ? action.slice('order.'.length) : '';
  return REAL_STATUSES.has(named) ? { status: named, anyIfUnknown: false } : null;
}

function auditMatchesEvent(
  a: { action: string; details: unknown; createdAt: Date },
  e: StatusEventInput
): boolean {
  const s = statusAuditOf(a.action, a.details);
  if (!s) return false;
  const same = s.status !== undefined ? s.status === e.toStatus : s.anyIfUnknown;
  return same && Math.abs(a.createdAt.getTime() - e.createdAt.getTime()) <= ACTOR_MATCH_MS;
}

/**
 * ONE one-to-one pairing of status audit rows with the OrderEvents they record, shared by the actor names and by the dropping of
 * duplicates: a row pairs with at most one event and an event with at most one row, nearest in time first. So one action never
 * lends its name to a second event (the assistant ships an order, a carrier marks it delivered 30 s later: the name stays on
 * `shipped`). The assistant's own rows carry no status (`via` and `conversationId` only), so they pair by time alone.
 */
function pairAuditsWithEvents<A extends { action: string; details: unknown; createdAt: Date }>(
  audits: A[],
  events: StatusEventInput[]
): Map<StatusEventInput, A> {
  const pairs: Array<{ a: A; e: StatusEventInput; gap: number }> = [];
  for (const e of events) {
    if (!REAL_STATUSES.has(e.toStatus)) continue;
    for (const a of audits)
      if (auditMatchesEvent(a, e))
        pairs.push({ a, e, gap: Math.abs(a.createdAt.getTime() - e.createdAt.getTime()) });
  }
  pairs.sort((x, y) => x.gap - y.gap);
  const byEvent = new Map<StatusEventInput, A>();
  const used = new Set<A>();
  for (const p of pairs) {
    if (byEvent.has(p.e) || used.has(p.a)) continue;
    byEvent.set(p.e, p.a);
    used.add(p.a);
  }
  return byEvent;
}

export function statusTimelineRows(
  events: StatusEventInput[],
  audits: StatusAuditInput[],
  showActors: boolean
): StatusTimelineRow[] {
  const paired = showActors
    ? pairAuditsWithEvents(
        audits.filter(a => a.actorName),
        events
      )
    : new Map<StatusEventInput, StatusAuditInput>();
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
    const name = paired.get(e)?.actorName;
    if (name) row.actorName = name;
    rows.push(row);
  }
  return rows;
}

/**
 * An audit row that records a status change (`order.<status>` from a merchant tool or the assistant, the tools' `order.status_updated`,
 * a full provider refund) is the SAME change as the `OrderEvent` `OrderService.updateStatus` appended: the timeline shows the event,
 * so the audit row is dropped, one row per event (its actor's name moves to the event: see statusTimelineRows). Two genuine events of
 * one kind keep their own rows: two partial refunds are not statuses and never match; a partial or queued provider refund has no
 * `refunded` event beside it, so it stays. Pairing is one-to-one, nearest in time first, within ACTOR_MATCH_MS.
 */
export function dropAuditCoveredByEvents<
  A extends { action: string; createdAt: Date; details: unknown },
>(audits: A[], events: StatusEventInput[]): A[] {
  const covered = new Set<A>(
    pairAuditsWithEvents(
      audits.filter(a => a.action !== STATUS_AUDIT_ACTION), // the route drops its own rows itself
      events
    ).values()
  );
  return audits.filter(a => !covered.has(a));
}
