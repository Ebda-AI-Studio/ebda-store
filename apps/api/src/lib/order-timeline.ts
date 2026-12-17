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

export function statusTimelineRows(
  events: StatusEventInput[],
  audits: StatusAuditInput[],
  showActors: boolean
): StatusTimelineRow[] {
  // every audit row that records the same change lends its actor, including the ones the timeline drops in favour of the event
  const statusAudits = audits.filter(a => a.actorName && statusAuditOf(a.action, a.details));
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
      const match = statusAudits.find(a => auditMatchesEvent(a, e));
      if (match?.actorName) row.actorName = match.actorName;
    }
    rows.push(row);
  }
  return rows;
}

/**
 * An audit row that records a status change (`order.<status>` from a merchant tool or the assistant, the tools' `order.status_updated`,
 * a full provider refund) is the SAME change as the `OrderEvent` `OrderService.updateStatus` appended: the timeline shows the event,
 * so the audit row is dropped, one row per event (its actor's name moves to the event: see statusTimelineRows). Two genuine events of
 * one kind keep their own rows: two partial refunds are not statuses and never match; a partial or queued provider refund has no
 * `refunded` event beside it, so it stays. Matching is one-to-one within ACTOR_MATCH_MS, oldest first.
 */
export function dropAuditCoveredByEvents<
  A extends { action: string; createdAt: Date; details: unknown },
>(audits: A[], events: StatusEventInput[]): A[] {
  const free = events.filter(e => REAL_STATUSES.has(e.toStatus));
  const covered = new Set<A>();
  for (const a of [...audits].sort((x, y) => x.createdAt.getTime() - y.createdAt.getTime())) {
    if (a.action === STATUS_AUDIT_ACTION) continue; // the route drops these itself
    const i = free.findIndex(e => auditMatchesEvent(a, e));
    if (i < 0) continue;
    free.splice(i, 1);
    covered.add(a);
  }
  return audits.filter(a => !covered.has(a));
}
