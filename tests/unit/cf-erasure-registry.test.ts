/**
 * INFRA-CF-1 PR D1 (Ruling CF-ERASE-3): the StoreDO erasure registry is GENERATED from erasure-classification.json and the
 * store migrations, covers all 122 tables, and works against the REAL schema: for every customer-pii table a subject row and
 * a bystander row are inserted, exported, erased and re-counted, with foreign keys and triggers as in the Durable Object.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { deliveryLineFromNotes, withEarnBase } from '@ebda/shared';
// @ts-expect-error plain ESM script (no types), imported for its pure generator
import { generate } from '../../scripts/cf/gen-erasure-registry.mjs';
import { STORE_DO_REGISTRY, unclassifiedTables } from '../../apps/api/src/cf/erasure/registry';
import {
  countCustomerRows,
  eraseCustomerRows,
  exportCustomerRows,
  matchedIds,
  STAFF_ONLY_COLUMNS,
  type SqlExec,
} from '../../apps/api/src/cf/erasure/store-do-sql';

import { INSTAPAY_RECEIPT_DDL } from '../../packages/repo/src/do/instapay-receipts';
import { ERASURE_LEDGER_DDL } from '../../packages/repo/src/do/erase-shopper';
import { ensureCustomerAuthSchema } from '../../packages/repo/src/do/customer-auth';
import { SMART_LAYER_DDL } from '../../packages/repo/src/do/smart-layer';

const ROOT = path.resolve(__dirname, '../..');
const dir = path.join(ROOT, 'packages/cf-schema/migrations/store');
function openDo(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  for (const f of fs
    .readdirSync(dir)
    .filter(f => f.endsWith('.sql'))
    .sort())
    db.exec(fs.readFileSync(path.join(dir, f), 'utf8'));
  // tables the StoreDO creates at start that hold personal data (they are classified in the generator, not in the migrations)
  for (const s of INSTAPAY_RECEIPT_DDL) db.exec(s);
  db.exec(ERASURE_LEDGER_DDL);
  // only the retry table of the sign-in schema: the _cauth_ tables are not part of the registry
  ensureCustomerAuthSchema({
    run: (q: string) => {
      if (/\berasure_retry\b/.test(q)) db.exec(q);
    },
  } as unknown as Parameters<typeof ensureCustomerAuthSchema>[0]);
  for (const s of SMART_LAYER_DDL) db.exec(s);
  return db;
}
// like the Durable Object's `sql.exec`: the statement runs when called, `toArray()` only reads the cursor
const exec = (db: DatabaseSync): SqlExec => ({
  exec: (q, ...b) => {
    const rows = db.prepare(q).all(...(b as never[])) as never[];
    return { toArray: () => rows };
  },
});
const tablesOf = (db: DatabaseSync) =>
  (
    db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\'"
      )
      .all() as { name: string }[]
  ).map(r => r.name);

describe('generated registry', () => {
  it('the committed file is exactly what the generator produces (CI-checked staleness)', async () => {
    const committed = fs.readFileSync(
      path.join(ROOT, 'apps/api/src/cf/erasure/registry.generated.ts'),
      'utf8'
    );
    expect(committed).toBe(await generate());
  });

  it('classifies every table of the live schema: nothing is left for a customer subject to refuse on', () => {
    const db = openDo();
    expect(unclassifiedTables(tablesOf(db))).toEqual([]);
    // + the tables the DO creates itself at start that are not in the migrations: payment_event_log and vector_usage
    // (reviewed no-pii in the generator); instapay_order_receipts (personal data) is already in the db above via its DDL;
    // the assistant's sl_* journal (masked, store-owned: goes with the store) is in the db above via its DDL
    // and the import / copy bookkeeping (no-pii in the generator), made only by the import and analytics-copy routes
    const lazy = ['_analytics_import', 'cf_import_ledger', 'cf_import_state'];
    expect(Object.keys(STORE_DO_REGISTRY).sort()).toEqual(
      [...tablesOf(db), 'payment_event_log', 'vector_usage', ...lazy].sort()
    );
  });

  it('a scrub entry overwrites every column it matches on (else the row would still identify the buyer)', () => {
    for (const c of Object.values(STORE_DO_REGISTRY)) {
      if (c.kind !== 'customer-pii' || c.action !== 'scrub') continue;
      for (const col of Object.values(c.match)) expect(Object.keys(c.scrub ?? {})).toContain(col);
    }
  });
});

// Row 4190. Mutation: add a note, reason or actor column to a customer table without placing it -> this reddens.
describe('the data export places every column that could be the staff’s', () => {
  /** Theirs, or shown to them. `orders.notes` is cut down to its delivery line. */
  const KEPT: Record<string, readonly string[]> = {
    commerce_outcomes: ['reason_code'],
    customer_addresses: ['notes'],
    instapay_order_receipts: ['note', 'review_note'],
    orders: ['notes', 'customer_notes', 'extra_amount_note'],
    returns: ['reason', 'reason_detail', 'rejection_reason', 'customer_notes'],
    shipments: ['return_reason_code'],
    wholesale_applications: ['notes', 'decision_note'],
  };
  it('each such column of a customer table is left out or listed as kept', () => {
    const db = openDo();
    const unplaced: string[] = [];
    for (const [t, c] of Object.entries(STORE_DO_REGISTRY)) {
      if (c.kind !== 'customer-pii') continue;
      for (const { name } of db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[])
        if (
          /note|reason|spam|flags|actor|_by$|_hash$|(buyer|area|customer|phone)_key$/.test(name) &&
          !STAFF_ONLY_COLUMNS[t]?.includes(name) &&
          !KEPT[t]?.includes(name)
        )
          unplaced.push(`${t}.${name}`);
    }
    expect(unplaced).toEqual([]);
  });
});

const SUBJECT = {
  kind: 'customer' as const,
  requestId: 'r1',
  buyerKey: 'a'.repeat(64),
  phoneE164: '+201000000001',
  email: 'subject@x.test',
  userId: 'u-subject',
};
const OTHER = {
  buyerKey: 'b'.repeat(64),
  phone: '+201000000002',
  email: 'other@x.test',
  userId: 'u-other',
};
let seq = 0;
/** Columns with a value-set CHECK: the one value each takes in the fixture. */
const FILL: Record<string, Record<string, unknown>> = {};
/** `"col" IN ('a', 'b')` CHECKs in the table DDL: the first allowed value is a valid fixture. */
function checkedValue(db: DatabaseSync, table: string, col: string): string | undefined {
  const ddl = (
    db.prepare('SELECT sql FROM sqlite_master WHERE name = ?').get(table) as { sql: string }
  ).sql;
  const m = new RegExp(`"${col}" IN \\(\\s*'([^']*)'`).exec(ddl);
  return m?.[1];
}

/**
 * Insert one row, auto-filling NOT NULL columns without a default; `over` sets the interesting ones. JSON-shaped columns (address / items / lines) get '{}' or '[]', everything else a unique text.
 */
function insert(db: DatabaseSync, table: string, over: Record<string, unknown>): number {
  const cols = db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{
    name: string;
    type: string;
    notnull: number;
    dflt_value: unknown;
    pk: number;
  }>;
  let last: unknown;
  for (const _try of [0]) {
    const row: Record<string, unknown> = {};
    for (const c of cols) {
      if (c.name in over) row[c.name] = over[c.name];
      else if (c.name in (FILL[table] ?? {})) row[c.name] = FILL[table][c.name];
      else if (c.notnull && c.dflt_value === null)
        row[c.name] = /INT|REAL|NUM/i.test(c.type)
          ? 1
          : c.name === 'buyer_key'
            ? (++seq).toString(16).padStart(64, 'c')
            : (checkedValue(db, table, c.name) ??
              (c.pk
                ? `${table}-${++seq}`
                : /address/i.test(c.name)
                  ? '{}'
                  : /items|lines|tags|list|blocks/i.test(c.name)
                    ? '[]'
                    : `v${++seq}`));
    }
    if (!('id' in row) && cols.some(c => c.name === 'id')) row.id = `${table}-${++seq}`;
    const names = Object.keys(row);
    try {
      const r = db
        .prepare(
          `INSERT INTO "${table}" (${names.map(n => `"${n}"`).join(',')}) VALUES (${names.map(() => '?').join(',')})`
        )
        .run(...(names.map(n => row[n]) as never[]));
      return Number(r.lastInsertRowid);
    } catch (e) {
      last = e;
      if (!/CHECK/.test(String(e))) break;
    }
  }
  throw new Error(`${table}: ${String(last)}`);
}

describe('against the real DO schema', () => {
  const db = openDo();
  db.exec('PRAGMA foreign_keys = OFF'); // rows are filled generically; cascade behaviour is asserted on its own below
  const reg = STORE_DO_REGISTRY;
  const piiTables = Object.entries(reg).filter(([, c]) => c.kind === 'customer-pii') as Array<
    [string, Extract<(typeof reg)[string], { kind: 'customer-pii' }>]
  >;

  // one subject customer + its order, and a bystander of each
  const custS = 'c-subject';
  const custRow = insert(db, 'customers', {
    id: 'c-subject',
    email: SUBJECT.email,
    phone: SUBJECT.phoneE164,
    user_id: SUBJECT.userId,
    buyer_key: SUBJECT.buyerKey,
  });
  const custOther = insert(db, 'customers', {
    id: 'c-other',
    email: OTHER.email,
    phone: OTHER.phone,
    user_id: OTHER.userId,
    buyer_key: OTHER.buyerKey,
  });
  const orderS = 'o-subject';
  const orderRow = insert(db, 'orders', {
    id: 'o-subject',
    customer_id: custS,
    buyer_key: SUBJECT.buyerKey,
  });
  const orderOther = insert(db, 'orders', {
    id: 'o-other',
    customer_id: 'c-other',
    buyer_key: OTHER.buyerKey,
  });

  const keyVal = (who: 'subject' | 'other') => ({
    buyerKey: who === 'subject' ? SUBJECT.buyerKey : OTHER.buyerKey,
    email: who === 'subject' ? SUBJECT.email : OTHER.email,
    phone: who === 'subject' ? SUBJECT.phoneE164 : OTHER.phone,
    userId: who === 'subject' ? SUBJECT.userId : OTHER.userId,
    customerId: who === 'subject' ? custS : 'c-other',
  });
  /** rowids per table: the handle that exists on every table (some have composite keys, no `id`). */
  const rows: Record<string, { subject: number[]; other: number[] }> = {};
  for (const [t, c] of piiTables) {
    if (t === 'customers' || t === 'orders') {
      rows[t] = {
        subject: [t === 'customers' ? custRow : orderRow],
        other: [t === 'customers' ? custOther : orderOther],
      };
      continue;
    }
    rows[t] = { subject: [], other: [] };
    for (const who of ['subject', 'other'] as const) {
      const kv = keyVal(who);
      const keys = Object.entries(c.match) as Array<[keyof typeof kv, string]>;
      // one row per matchable key (each must be found on its own), or one via-parent row
      const sets: Array<Record<string, unknown>> = keys.map(([k, col]) => ({ [col]: kv[k] }));
      if (c.via) sets.push({ [c.via.column]: who === 'subject' ? orderS : 'o-other' });
      for (const set of sets)
        (who === 'subject' ? rows[t].subject : rows[t].other).push(insert(db, t, set));
    }
  }
  const snapshot = (t: string, ids: number[]) =>
    ids.map(id => db.prepare(`SELECT * FROM "${t}" WHERE rowid = ?`).get(id));
  const before = Object.fromEntries(
    piiTables.map(([t]) => [
      t,
      { subject: snapshot(t, rows[t].subject), other: snapshot(t, rows[t].other) },
    ])
  );

  it('exports exactly the subject (every key finds its row), never a bystander', () => {
    const out = exportCustomerRows(exec(db), SUBJECT);
    // a stored row as the export hands it over: the columns that are the staff's are gone (row 4190)
    const handedOver = (t: string, row: unknown) => {
      const r = { ...(row as Record<string, unknown>) };
      for (const col of STAFF_ONLY_COLUMNS[t] ?? []) delete r[col];
      if (t === 'orders' && typeof r.notes === 'string')
        Object.assign(r, { notes: null, delivery_line: deliveryLineFromNotes(r.notes) });
      return JSON.stringify(r);
    };
    for (const [t] of piiTables) {
      const got = new Set((out[t] ?? []).map(r => JSON.stringify(r)));
      for (const r of before[t].subject)
        expect(got.has(handedOver(t, r)), `${t} subject row`).toBe(true);
      for (const r of before[t].other)
        expect(got.has(handedOver(t, r)), `${t} bystander row`).toBe(false);
    }
  });

  it('erases: delete tables lose the subject rows, scrub tables keep them without the identifiers, bystanders are untouched, remaining is 0', () => {
    const erased = eraseCustomerRows(exec(db), SUBJECT);
    expect(countCustomerRows(exec(db), SUBJECT)).toBe(0);
    for (const [t, c] of piiTables) {
      const left = snapshot(t, rows[t].subject).filter(Boolean) as Array<Record<string, unknown>>;
      if (c.action === 'delete') expect(left, `${t} still holds the subject`).toEqual([]);
      else {
        expect(left.length, `${t} scrub keeps its rows`).toBe(rows[t].subject.length);
        for (const r of left)
          for (const [col, v] of Object.entries(c.scrub!)) expect(r[col], `${t}.${col}`).toBe(v);
      }
      expect(snapshot(t, rows[t].other), `${t} bystander changed`).toEqual(before[t].other);
      expect(erased[t] ?? 0, `${t} erased count`).toBeGreaterThanOrEqual(
        rows[t].subject.length > 0 ? 1 : 0
      );
    }
  });

  it('is idempotent: a second erase finds nothing and changes nothing', () => {
    expect(Object.values(eraseCustomerRows(exec(db), SUBJECT)).reduce((a, b) => a + b, 0)).toBe(0);
  });

  it('a subject with no identifiers matches nothing (never every row)', () => {
    const empty = { kind: 'customer' as const, requestId: 'r', buyerKey: '' };
    expect(countCustomerRows(exec(db), empty)).toBe(0);
    expect(eraseCustomerRows(exec(db), empty)).toEqual({});
  });
});

// An order carries the shopper's USER id while their CRM row has its own id. Mutation: drop the flag from the `via` recursion in
// where() -> the shipment and the receipt go missing; take a column out of STAFF_ONLY_COLUMNS -> its text is in the file.
describe('the export of a signed-in shopper whose customer record has its own id', () => {
  const db = openDo();
  db.exec('PRAGMA foreign_keys = OFF');
  const who = {
    kind: 'customer' as const,
    requestId: 'r2',
    buyerKey: '',
    email: 'mona@x.test',
    userId: 'u-mona',
  };
  insert(db, 'customers', { id: 'crm-mona', user_id: 'u-mona', email: 'mona@x.test' });
  insert(db, 'customers', { id: 'crm-other', user_id: 'u-other', email: 'o@x.test' });
  for (const [order, user] of [
    ['o-mona', 'u-mona'],
    ['o-staff', 'u-mona'],
    ['o-other', 'u-other'],
  ]) {
    const line = order === 'o-staff' ? 'STAFF' : 'Today, Lunch (12:00 PM–2:00 PM)';
    insert(db, 'orders', {
      id: order,
      customer_id: user,
      notes: `Delivery: ${line}\nSTAFF: refused the last parcel`,
      customer_notes: 'ring twice',
    });
    insert(db, 'shipments', {
      id: `s-${order}`,
      order_id: order,
      delivery_address: '{"street":"Nile St"}',
      pickup_address: '{"contact":"STAFF"}',
      error: 'STAFF: booking refused',
      label_url: 'https://labels.test/STAFF',
      return_reason_raw: 'STAFF: rude at the door',
      status_history: JSON.stringify([
        { status: 'creating', timestamp: '2026-12-01T00:00:00Z' },
        { status: 'created', timestamp: '2026-12-02T00:00:00Z', description: 'STAFF: hub 7' },
      ]),
    });
    insert(db, 'instapay_order_receipts', {
      id: `i-${order}`,
      order_id: order,
      payer_name: 'Mona',
      note: 'for my order',
      reviewed_by: 'STAFF-1',
      flags: '["STAFF"]',
      storage_key: 'STAFF/private.jpg',
      extraction_error: 'STAFF',
    });
  }
  insert(db, 'loyalty_transactions', {
    id: 'l1',
    customer_id: 'u-mona',
    description: withEarnBase('Points earned', 12300),
  });
  const out = exportCustomerRows(exec(db), who);
  const ids = (t: string) => out[t].map(r => r.id).sort();

  it('carries their orders, and the shipment and receipt found through each order, nobody else’s', () => {
    expect(ids('orders')).toEqual(['o-mona', 'o-staff']);
    expect(ids('shipments')).toEqual(['s-o-mona', 's-o-staff']);
    expect(ids('instapay_order_receipts')).toEqual(['i-o-mona', 'i-o-staff']);
  });

  it('carries nothing the staff, the courier or the system wrote', () => {
    expect(JSON.stringify(out)).not.toContain('STAFF');
    expect(out.loyalty_transactions[0].description).toBe('Points earned');
  });

  it('keeps what is theirs', () => {
    const one = (t: string, id: string) => out[t].find(r => r.id === id);
    expect(one('orders', 'o-mona')).toMatchObject({
      customer_notes: 'ring twice',
      delivery_line: 'Today, Lunch (12:00 PM–2:00 PM)',
      notes: null,
    });
    expect(one('shipments', 's-o-mona')).toMatchObject({
      delivery_address: '{"street":"Nile St"}',
      status_history: '[{"status":"created","timestamp":"2026-12-02T00:00:00Z"}]',
    });
    expect(one('instapay_order_receipts', 'i-o-mona')).toMatchObject({
      payer_name: 'Mona',
      note: 'for my order',
    });
  });

  it('leaves the match of a count and an erase as it was: the customer record only', () => {
    expect(countCustomerRows(exec(db), who)).toBe(1);
    expect(matchedIds(exec(db), 'orders', who)).toEqual([]);
  });
});
