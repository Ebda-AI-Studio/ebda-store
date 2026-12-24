// What the cutover does with EVERY table the Cloudflare schema (and the StoreDO at run time) holds.
// The plan (scripts/cf/lib/plan.mjs) maps every Postgres-backed table by itself, because it is generated from the
// same generator as the schema. This file owns the rest: the tables that have NO Postgres twin, each with an explicit
// "what must be true at cutover" rule that verify-store.mjs checks with row counts AND sha256 checksums, and the
// tables the StoreDO creates lazily at run time. packages/cf-migrate/test/coverage.test.ts fails when a table exists
// that is in neither place, so a new table cannot reach the cutover unmapped (Ruling CUTOVER-5).
import { TableDigest } from './canon.mjs';

/**
 * Cloudflare-only tables of the generated schema (no Postgres source). Key = `<db>:<table>`.
 * `acceptable`: the row sets that are correct right after the import, as arrays of rows aligned with the table's
 * columns (plan order). verify compares the target's count + digest with each; any one equal is a pass.
 */
export const CF_ONLY_TABLES = {
  'store-do:backorder_fills': {
    how: 'starts-empty',
    why: 'written when a purchase order fills a backorder on the DO; fills received before are not backfilled',
    acceptable: [[]],
  },
  'store-do:commerce_outcomes': {
    how: 'starts-empty',
    why: 'CI-1 capture rows are written by live traffic only; Postgres never had them',
    acceptable: [[]],
  },
  'store-do:d1_outbox': {
    how: 'starts-empty',
    why: 'DO-to-D1 directory outbox; rows exist only once the DO is live',
    acceptable: [[]],
  },
  'store-do:books_outbox': {
    how: 'starts-empty',
    why: 'money facts of live traffic only, and only while the store switch books_self_correct is on; the import raises do_flags.books_load, so it writes none',
    acceptable: [[]],
  },
  'store-do:do_flags': {
    how: 'flags-down',
    why: 'the import raises do_flags.gold_reprice (or books_load) inside its own transaction and clears it; nothing else may be set',
    acceptable: [[], [['gold_reprice', 0]]],
  },
  'd1:entity_index': {
    how: 'derived',
    why: 'rebuilt from the store tables (orders, payments, shipments, customers, returns); verified against them',
    acceptable: null,
  },
  'd1:platform_audit_log': {
    how: 'starts-empty',
    why: 'Postgres has no such table; the audit family copies store-less audit_logs rows in (N-10d), and rows born in D1 after that flip are not in Postgres',
    acceptable: [[]],
  },
};

/**
 * Tables the StoreDO creates at run time (not in the generated DDL). They are never imported: a marker is only
 * meaningful for a request that happened on the DO, and the DO has served none before the seal. `erasure` says how
 * personal data in them goes away: `ttl` = purged by the writer after 24 h; `derived` = rebuilt from rows that are
 * erased through their own tables; `no-pii` = counters / state with no subject data.
 */
export const DO_RUNTIME_TABLES = {
  _migrations: { erasure: 'no-pii', why: 'schema migration bookkeeping' },
  lst_exp: {
    erasure: 'no-pii',
    why: 'AuthStateDO, never a StoreDO (packages/repo/src/do/auth-lists.ts): the date a key list expires. It holds a fixed list name (email:failed:corrupt and the like) and a time, no subject data; the next push to an empty list clears it',
  },
  _identity: { erasure: 'no-pii', why: 'the one-store binding of this DO' },
  _idempotency: {
    erasure: 'ttl',
    why: 'keyed write replay results, purged after 24 h (rpc/writes.ts)',
  },
  _stock_ops: { erasure: 'ttl', why: 'keyed stock operation markers (do/stock-ops.ts)' },
  _money_ops: { erasure: 'ttl', why: 'keyed money operation markers (do/money-ops.ts)' },
  payment_event_log: {
    erasure: 'no-pii',
    why: 'provider event ids already applied; also a generated table',
  },
  instapay_order_receipts: {
    erasure: 'ttl',
    why: 'InstaPay order receipts of a DO store (Ruling INSTAPAY-DO-1): payer fields scrubbed 180 days after a decision and on the shopper erasure, screenshots kept; imported from the platform table at cutover (PG_SOURCED_DO_TABLES, Ruling CF-R6A-4)',
  },
  sl_turns: {
    erasure: 'ttl',
    why: "the assistant's masked journal (Smart Layer, Ruling SL-STORE-1; do/smart-layer.ts): turns; kept 90 days by the DO alarm, removed with the store; created at DO start, never imported by the cutover",
  },
  sl_audit: {
    erasure: 'ttl',
    why: "the assistant's masked journal (Smart Layer, Ruling SL-STORE-1; do/smart-layer.ts): audit rows; kept 90 days by the DO alarm, removed with the store; created at DO start, never imported by the cutover",
  },
  sl_previews: {
    erasure: 'ttl',
    why: "the assistant's masked journal (Smart Layer, Ruling SL-STORE-1; do/smart-layer.ts): previews; kept 90 days by the DO alarm, removed with the store; created at DO start, never imported by the cutover",
  },
  sl_applied: {
    erasure: 'ttl',
    why: "the assistant's masked journal (Smart Layer, Ruling SL-STORE-1; do/smart-layer.ts): applied records; kept 90 days by the DO alarm, removed with the store; created at DO start, never imported by the cutover",
  },
  sl_approvals: {
    erasure: 'ttl',
    why: "the assistant's masked journal (Smart Layer, Ruling SL-STORE-1; do/smart-layer.ts): approvals (token hash only); kept 90 days by the DO alarm, removed with the store; created at DO start, never imported by the cutover",
  },
  sl_decisions: {
    erasure: 'ttl',
    why: "the assistant's masked journal (Smart Layer, Ruling SL-STORE-1; do/smart-layer.ts): confirm decisions; kept 90 days by the DO alarm, removed with the store; created at DO start, never imported by the cutover",
  },
  sl_counters: {
    erasure: 'ttl',
    why: "the assistant's masked journal (Smart Layer, Ruling SL-STORE-1; do/smart-layer.ts): rate-limit hits; kept 90 days by the DO alarm, removed with the store; created at DO start, never imported by the cutover",
  },
  _cauth_users: {
    erasure: 'ttl',
    why: 'storefront customer credentials of a DO store (NEON-ZERO-1 N-9, Ruling NZ-A3): internal, excluded from the backup / export; erased by eraseCustomer (anonymise), imported from Postgres by cutover-customer-auth.mjs (not by __import)',
  },
  _cauth_refresh: {
    erasure: 'ttl',
    why: 'customer refresh tokens (sha256), purged by the DO alarm, deleted by eraseCustomer (N-9)',
  },
  _cauth_tokens: {
    erasure: 'ttl',
    why: 'customer email-verification / password-reset tokens (sha256), single use, purged by the DO alarm (N-9)',
  },
  _cauth_passkeys: {
    erasure: 'ttl',
    why: 'customer WebAuthn public keys, deleted by eraseCustomer and on every password change / reset (N-9)',
  },
  _cauth_state: { erasure: 'no-pii', why: 'the customer-auth import live flag (N-9)' },
  erasure_ledger: {
    erasure: 'ttl',
    why: 'the saved scope of a shopper erasure (Ruling CF-R6A-3), purged after 30 days and by the subject erasure; never imported, an erasure in flight at the flip is retried',
  },
  erasure_retry: {
    erasure: 'ttl',
    why: 'backoff state of a stuck shopper closure, keyed by the subject user id (customer-auth.ts); deleted by eraseCustomer (every erasure path ends there) and by noteErasureRetry(ok); never imported',
  },
  search_dirty: { erasure: 'derived', why: 'queue of rows to re-index' },
  product_vector_state: { erasure: 'derived', why: 'embedding bookkeeping, rebuilt from products' },
  vector_usage: { erasure: 'no-pii', why: 'Workers AI spend counter per day' },
  premium_ai_budget_day: {
    erasure: 'no-pii',
    why: 'PremiumAiBudget shard aggregate only, no store, shopper, or attempt identifiers; overwritten on rollover and never part of StoreDO data.',
  },
  premium_ai_budget_stores: {
    erasure: 'ttl',
    why: 'PremiumAiBudget isolated shard counters keyed by internal store ID. Old identifiers are cleared by the UTC midnight alarm (including idle shards) or on next-day rollover, never copied by StoreDO cutover.',
  },
  premium_ai_budget_attempts: {
    erasure: 'ttl',
    why: 'PremiumAiBudget isolated shard attempt IDs, cleared by the UTC midnight alarm or next-day rollover, never copied by StoreDO cutover.',
  },
  premium_ai_budget_reservations: {
    erasure: 'ttl',
    why: 'PremiumAiBudget settle-down reservations (claim id, store id, reserved cost), deleted on settle expiry, by the UTC midnight alarm or next-day rollover, never copied by StoreDO cutover.',
  },
};
/**
 * DO runtime tables that DO carry data across the cutover: they have no generated plan table, but a Postgres source.
 * Key = DO table. `origin` = the Postgres table, `filter(alias)` = the rows of it that belong to this table, `columns` =
 * [DO column, kind] in DO order (the Postgres column has the same name), `ignored` = Postgres columns deliberately not
 * carried (checked: any other Postgres column the table gains stops the run, like a dropped plan column does).
 * Ruling CF-R6A-4: a store with orders awaiting payment confirmation can be flipped, because the receipt that proves the
 * transfer moves with the order.
 */
export const PG_SOURCED_DO_TABLES = {
  instapay_order_receipts: {
    origin: 'instapay_receipts',
    filter: a => `${a}.kind = 'order'`,
    pk: ['id'],
    ignored: ['kind', 'claim_id', 'updated_at'],
    columns: [
      ['id', 'text'],
      ['store_id', 'text'],
      ['order_id', 'text'],
      ['payment_id', 'text'],
      ['storage_key', 'text'],
      ['mime_type', 'text'],
      ['size_bytes', 'int'],
      ['sha256', 'text'],
      ['status', 'text'],
      ['extraction_status', 'text'],
      ['extraction_error', 'text'],
      ['extracted', 'json'],
      ['confidence', 'float'],
      ['amount_minor', 'int'],
      ['reference', 'text'],
      ['reference_key', 'text'],
      ['transferred_at', 'date'],
      ['payer_name', 'text'],
      ['payer_address', 'text'],
      ['payer_mobile', 'text'],
      ['payer_bank', 'text'],
      ['receiver_name', 'text'],
      ['receiver_handle', 'text'],
      ['receiver_mobile', 'text'],
      ['note', 'text'],
      ['expected_amount_minor', 'int'],
      ['expected_receiver', 'text'],
      ['flags', 'list'],
      ['review_note', 'text'],
      ['reviewed_by', 'text'],
      ['reviewed_at', 'date'],
      ['submitted_at', 'date'],
      ['image_deleted_at', 'date'],
      ['personal_scrubbed_at', 'date'],
      ['created_at', 'date'],
    ],
  },
};

/** The plan-shaped table objects of PG_SOURCED_DO_TABLES (what bindTable / tableQuery / sourceDigest take). */
export function pgSourcedTables() {
  return Object.entries(PG_SOURCED_DO_TABLES).map(([name, r]) => ({
    db: 'store-do',
    name,
    origin: r.origin,
    pk: r.pk,
    fks: [],
    inPg: true,
    filter: r.filter,
    ignored: r.ignored,
    columns: r.columns.map(([col, kind]) => ({ col, src: col, kind, extra: false })),
  }));
}

/** FTS virtual tables and their shadow tables: derived search state, re-marked dirty by triggers on restore */
export const DO_DERIVED_TABLE = /^(product_search_fts|customer_search_fts)/;

/** true when a table of a live StoreDO is accounted for by the plan, the CF-only rules or the runtime registry */
export function knownDoTable(name, planNames) {
  return (
    planNames.has(name) ||
    name in DO_RUNTIME_TABLES ||
    DO_DERIVED_TABLE.test(name) ||
    name.startsWith('cf_') ||
    name.startsWith('sqlite_') ||
    name.startsWith('__miniflare') // local workerd's own DO bookkeeping (rehearsal only)
  );
}

/** the `{count, digest}` each acceptable row set produces, for a plan table (columns in plan order) */
export async function acceptableDigests(table, rule) {
  if (!rule?.acceptable) return [];
  const names = table.columns.map(c => c.col);
  const out = [];
  for (const rows of rule.acceptable) {
    const d = new TableDigest();
    for (const r of rows) await d.add(names, r, table.pk);
    out.push(await d.finish());
  }
  return out;
}
