/** Registry-driven export/erase over DO SQLite. Pure over a structural `sql`, so it unit-tests anywhere. */
import { deliveryLineFromNotes, stripEarnBase } from '@ebda/shared';
import { shopperShipmentHistory } from '../../lib/customer-shipment';
import { STORE_DO_REGISTRY, type TableClass } from './registry';
import type { CustomerSubject } from './types';

export interface SqlExec {
  exec(q: string, ...b: unknown[]): { toArray(): Array<Record<string, unknown>> };
}

type PiiClass = Extract<TableClass, { kind: 'customer-pii' }>;

type Clause = { clause: string; args: unknown[] };

/**
 * The WHERE that finds a subject in one table, or null when the subject carries nothing this table can be matched on.
 * `customerId` is matched through the customers rows the subject resolves to (email / phone / user / buyer key), and a
 * `via` table through its parent's match, so a child never needs a copy of the subject's identifiers.
 */
function where(
  reg: Registry,
  table: string,
  s: CustomerSubject,
  depth = 0,
  userIsCustomerKey = false
): Clause | null {
  const c = reg[table];
  if (!c || c.kind !== 'customer-pii' || depth > 2) return null;
  const parts: string[] = [];
  const args: unknown[] = [];
  const direct: Array<[string | undefined, string | undefined]> = [
    [c.match.buyerKey, s.buyerKey],
    [c.match.email, s.email?.trim().toLowerCase()],
    [c.match.phone, s.phoneE164],
    [c.match.userId, s.userId],
  ];
  for (const [col, val] of direct)
    if (col && val) {
      parts.push(`${col} = ?`);
      args.push(val);
    }
  if (c.match.customerId) {
    // EXPORT only: the customer-keyed tables (wallet, ledger, orders) are keyed by the shopper's USER id (Ruling CF-FIX-2), and the
    // CRM `customers` row has its own id, so matching through `customers.id` alone left them out of a data-portability export
    // whenever the two differ. The subject's own user id is theirs by definition, so it is matched directly as well, and a `via`
    // table follows its parent. Erasure and counts keep the old match (the erasure op writes the balance off first and owns the
    // wallet rows).
    if (userIsCustomerKey && s.userId) {
      parts.push(`${c.match.customerId} = ?`);
      args.push(s.userId);
    }
    const sub = where(reg, 'customers', s, depth + 1);
    if (sub) {
      parts.push(`${c.match.customerId} IN (SELECT id FROM customers WHERE ${sub.clause})`);
      args.push(...sub.args);
    }
  }
  if (c.via) {
    const sub = where(reg, c.via.table, s, depth + 1, userIsCustomerKey);
    if (sub) {
      parts.push(`${c.via.column} IN (SELECT id FROM ${c.via.table} WHERE ${sub.clause})`);
      args.push(...sub.args);
    }
  }
  return parts.length ? { clause: parts.join(' OR '), args } : null;
}

type Registry = Record<string, TableClass>;

/**
 * Erase order matters: a `via` table is handled BEFORE its parent (the parent's scrub would hide the subject from it)
 * and `customers` LAST (every `customerId` child resolves the subject through it).
 */
function piiTables(reg: Registry): Array<[string, PiiClass]> {
  const rank = (t: string, c: PiiClass) => (t === 'customers' ? 2 : c.via ? 0 : 1);
  return Object.entries(reg)
    .filter((e): e is [string, PiiClass] => e[1].kind === 'customer-pii')
    .sort((a, b) => rank(...a) - rank(...b) || (a[0] < b[0] ? -1 : 1));
}

/** The ids of the rows of `table` that match the subject (same WHERE as the erase), e.g. the subject's orders. */
export function matchedIds(
  sql: SqlExec,
  table: string,
  s: CustomerSubject,
  reg: Registry = STORE_DO_REGISTRY
): string[] {
  const w = where(reg, table, s);
  return w
    ? sql
        .exec(`SELECT id FROM ${table} WHERE ${w.clause}`, ...w.args)
        .toArray()
        .map(r => r.id as string)
    : [];
}

/**
 * What never goes into a person's own data export: what the shop's staff and the system note ABOUT them, which staff account
 * acted, and the platform's own matching keys. What they wrote or are shown stays (`returns.customer_notes`, `reason` and
 * `rejection_reason`, the note on their own address, their transfer note, the answer to their receipt or wholesale request).
 * The staff note on a return is left out by register row 4190, although the status mail quotes it. A new column that looks
 * like a note, a reason, an actor or a matching key has to be placed here or in the kept list of tests/unit/cf-erasure-registry.test.ts.
 */
// pq-allow(unused-export): test seam, imported by tests/unit/cf-erasure-registry.test.ts
export const STAFF_ONLY_COLUMNS: Record<string, readonly string[]> = {
  customers: ['notes', 'buyer_key'],
  returns: ['admin_notes', 'approved_by', 'rejected_by'],
  affiliates: ['notes', 'approved_by'],
  wallet_transactions: ['actor_id', 'note'], // their wallet page shows neither (wallet.routes.ts)
  wholesale_applications: ['decided_by'],
  reviews: ['rejection_reason', 'spam_score', 'spam_reasons'],
  // who checked it, what the check raised, and the shop's private file key and reader state
  instapay_order_receipts: [
    'reviewed_by',
    'flags',
    'storage_key',
    'reference_key',
    'confidence',
    'extraction_error',
  ],
  orders: ['buyer_key', 'area_key', 'checkout_request_hash'],
  // the pickup contact is the shop's; a label, a booking error and the courier's free text are the shop's too (customer-shipment.ts)
  shipments: [
    'pickup_address',
    'label_url',
    'carrier_shipment_id',
    'carrier_transaction_id',
    'error',
    'create_attempts',
    'last_polled_at',
    'return_reason_raw',
    'area_key',
  ],
  commerce_outcomes: ['reason_raw', 'buyer_key', 'area_key'], // the same courier text as on the shipment
  // matching keys only
  notification_logs: ['recipient_phone_hash', 'recipient_email_hash'],
  sms_marketing_consents: ['customer_key', 'phone_key'],
  store_whatsapp_consents: ['buyer_key'],
};

function withoutStaffColumns(table: string, row: Record<string, unknown>) {
  const out = { ...row };
  for (const column of STAFF_ONLY_COLUMNS[table] ?? []) delete out[column];
  return out;
}

export function exportCustomerRows(
  sql: SqlExec,
  s: CustomerSubject,
  reg: Registry = STORE_DO_REGISTRY
) {
  const tables: Record<string, Array<Record<string, unknown>>> = {};
  for (const [t, c] of piiTables(reg)) {
    const w = where(reg, t, s, 0, true);
    const rows = w ? sql.exec(`SELECT * FROM ${t} WHERE ${w.clause}`, ...w.args).toArray() : [];
    tables[t] = rows.map(row => withoutStaffColumns(t, row));
  }
  if (tables.orders) tables.orders = tables.orders.map(withoutInternalNotes);
  if (tables.shipments) tables.shipments = tables.shipments.map(withShopperHistory);
  if (tables.loyalty_transactions)
    tables.loyalty_transactions = tables.loyalty_transactions.map(t => ({
      ...t,
      description: stripEarnBase(t.description as string | null),
    }));
  return tables;
}

/** Each step's status and time, as on the shopper's own tracking page: the text beside them is the courier's or the shop's. */
function withShopperHistory(shipment: Record<string, unknown>): Record<string, unknown> {
  if (typeof shipment.status_history !== 'string') return shipment;
  let steps: unknown = [];
  try {
    steps = JSON.parse(shipment.status_history);
  } catch {
    // unreadable text is never handed over as it is
  }
  return { ...shipment, status_history: JSON.stringify(shopperShipmentHistory(steps)) };
}

/** `orders.notes` holds the store's own and the system's lines: the person gets its delivery line only. Their own text is `customer_notes`. */
function withoutInternalNotes(order: Record<string, unknown>): Record<string, unknown> {
  if (typeof order.notes !== 'string') return order;
  return { ...order, notes: null, delivery_line: deliveryLineFromNotes(order.notes) };
}

export function countCustomerRows(
  sql: SqlExec,
  s: CustomerSubject,
  reg: Registry = STORE_DO_REGISTRY
): number {
  let n = 0;
  for (const [t, c] of piiTables(reg)) {
    const w = where(reg, t, s);
    if (w)
      n += sql.exec(`SELECT count(*) AS n FROM ${t} WHERE ${w.clause}`, ...w.args).toArray()[0]
        .n as number;
  }
  return n;
}

/** Caller wraps in transactionSync. Returns rows affected per table. */
export function eraseCustomerRows(
  sql: SqlExec,
  s: CustomerSubject,
  reg: Registry = STORE_DO_REGISTRY
): Record<string, number> {
  const out: Record<string, number> = {};
  // commerce_outcomes is append-only; its trigger lets buyer_key -> NULL only while do_flags.erasure = 1 (0002_invariants.sql).
  // The flag is raised for this erase and lowered after it (the caller's transactionSync also rolls it back on failure).
  const hasFlags =
    sql
      .exec("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'do_flags'")
      .toArray().length > 0;
  const flag = (v: 0 | 1) =>
    hasFlags &&
    sql.exec(
      "INSERT INTO do_flags (name, value) VALUES ('erasure', ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value",
      v
    );
  flag(1);
  for (const [t, c] of piiTables(reg)) {
    const w = where(reg, t, s);
    if (!w) continue;
    const n = sql.exec(`SELECT count(*) AS n FROM ${t} WHERE ${w.clause}`, ...w.args).toArray()[0]
      .n as number;
    if (c.action === 'delete') sql.exec(`DELETE FROM ${t} WHERE ${w.clause}`, ...w.args);
    else {
      const cols = Object.entries(c.scrub ?? {});
      if (!cols.length) throw new Error(`${t}: scrub action without columns`);
      // Scrub the identifying columns themselves too, or the row would still match (and still identify).
      sql.exec(
        `UPDATE ${t} SET ${cols.map(([k]) => `${k} = ?`).join(', ')} WHERE ${w.clause}`,
        ...cols.map(([, v]) => v),
        ...w.args
      );
    }
    out[t] = n;
  }
  flag(0);
  return out;
}
