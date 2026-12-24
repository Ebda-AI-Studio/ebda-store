import { postOrderSaleJournal, postRefundJournal } from './ledger';
import { type queueMoneyAlert, takeMoneyAlerts } from './refundable';
import { replayRefundJournals } from './returns';
import { MoneyError, type SyncSql } from './sync-sql';

/**
 * Books that follow the money by themselves (BOOKS-SELF-CORRECT-1, step 1; BOOKS-REPAIR-STEP1-1222: built switched OFF).
 *
 * While the store's switch is on, a database trigger (store/0018_books_outbox_triggers.sql) leaves a `books_outbox` row beside every
 * paid order and every refund. The store's ALARM posts the entry afterwards, in a transaction of its own, so a books fault can never
 * take a payment or a refund with it. It calls the same journal ops, with the same keys, as the queued jobs and the hourly repair:
 * whichever runs first wins and the others find the entry. A posted row is deleted; a failed one stays and is tried again.
 */
const SWITCH = 'books_self_correct';
const HOUR_MS = 3_600_000;
/** The wait after try 1, 2, 3, 4; every later try waits 6 hours, without an end. */
const WAITS_MS = [60_000, 300_000, 1_800_000, HOUR_MS, 6 * HOUR_MS];
const STUCK_AFTER = 3;
/** `due_at` of a row that waits for no posting: an alert (as JSON in `last_code`) that the hourly job takes away and sends. */
const ALERT_AT = 8_640_000_000_000_000;
/** Orders (and trimmed entries) one hourly run names at most; the rest follow in the next. */
const ALERTS_PER_RUN = 20;
/** Raised while the store's plan has no books; no row = the plan has them. */
const PLAN_OFF = 'books_plan_off';

const flagOn = (db: SyncSql, name: string): boolean =>
  Number(db.all('SELECT value FROM do_flags WHERE name = ?1', [name])[0]?.value ?? 0) === 1;

const booksSwitchOn = (db: SyncSql): boolean => flagOn(db, SWITCH);

const accountingOn = (db: SyncSql, storeId: string): boolean =>
  !!db.all('SELECT accounting_enabled FROM store_config WHERE store_id = ?1', [storeId])[0]
    ?.accounting_enabled;

/** Turn the switch. On posts no history (rows start with the next money fact); off drops what waits, the jobs go on as before. */
export function setBooksSwitch(db: SyncSql, storeId: string, on: boolean): { on: boolean } {
  if (on && !accountingOn(db, storeId))
    throw new MoneyError('ACCOUNTING_OFF', 'the books of this store are off', 409);
  db.run(
    'INSERT INTO do_flags (name, value) VALUES (?1, ?2) ON CONFLICT (name) DO UPDATE SET value = excluded.value',
    [SWITCH, on ? 1 : 0]
  );
  if (!on) db.run('DELETE FROM books_outbox WHERE due_at < ?1', [ALERT_AT]);
  setBooksPlan(db, true); // the route that turns the switch on has just checked the plan
  return { on };
}

/**
 * Whether the store's plan has books (`accounting.basic`). The plan lives outside the store, so the hourly job looks it up, as the
 * queued jobs do, and says so here; the store's OWN posting stops within that hour and goes on when the plan has books again.
 * The hourly repair (`repairMissingSaleJournals`) does not ask the plan, on purpose: it follows the accounting setting alone, so
 * sales made meanwhile are in the books when the plan comes back. Skipping them would leave those older than its window missing.
 */
export function setBooksPlan(db: SyncSql, allowed: boolean): { allowed: boolean } {
  if (allowed) db.run('DELETE FROM do_flags WHERE name = ?1', [PLAN_OFF]);
  else db.run('INSERT OR REPLACE INTO do_flags (name, value) VALUES (?1, 1)', [PLAN_OFF]);
  return { allowed };
}

/**
 * Keep the triggers silent while a backup is loaded: restored rows are history, not new money facts. A load that fails leaves nothing
 * held: it is one transaction, or (part by part) it empties every table again, `do_flags` included.
 */
export function holdBooksTriggers(sql: { exec(q: string): unknown }, hold: boolean): void {
  sql.exec(
    hold
      ? "INSERT OR REPLACE INTO do_flags (name, value) VALUES ('books_load', 1)"
      : "DELETE FROM do_flags WHERE name = 'books_load'"
  );
}

/** When the next row is due (epoch ms); null = nothing waits, or the switch is off (one indexed read). */
export function nextBooksDue(db: SyncSql): number | null {
  if (!booksSwitchOn(db)) return null;
  const at = db.all('SELECT MIN(due_at) AS at FROM books_outbox WHERE due_at < ?1', [ALERT_AT])[0]
    ?.at;
  return at === null || at === undefined ? null : Number(at);
}

/**
 * Take the next due order. The try is counted and the next one set BEFORE any work, and the caller saves that first: an order that
 * kills the object waits like any other failure and never blocks the next one.
 */
export function claimBooksDue(
  db: SyncSql,
  now = Date.now()
): { orderId: string; attempts: number } | null {
  if (!booksSwitchOn(db)) return null;
  const orderId = db.all(
    'SELECT order_id FROM books_outbox WHERE due_at <= ?1 ORDER BY due_at LIMIT 1',
    [now]
  )[0]?.order_id as string | undefined;
  if (orderId === undefined) return null;
  const attempts =
    Number(
      db.all('SELECT MAX(attempts) AS n FROM books_outbox WHERE order_id = ?1', [orderId])[0]?.n ??
        0
    ) + 1;
  db.run('UPDATE books_outbox SET attempts = ?1, due_at = ?2 WHERE order_id = ?3 AND due_at < ?4', [
    attempts,
    now + WAITS_MS[Math.min(attempts, WAITS_MS.length) - 1],
    orderId,
    ALERT_AT,
  ]);
  return { orderId, attempts };
}

/** Post what the order's rows ask for. Returns a code when the entry stands but its parked courier receipt could not be applied. */
function settleOrder(db: SyncSql, storeId: string, orderId: string, now: number): string | null {
  const o = db.all(
    'SELECT status, total FROM orders WHERE id = ?1 AND store_id = ?2 AND deleted_at IS NULL',
    [orderId, storeId]
  )[0];
  if (!o) return null;
  const saleBooked = !!db.all(
    `SELECT 1 AS x FROM journal_entries WHERE store_id = ?1 AND source = 'order' AND source_id = ?2`,
    [storeId, orderId]
  )[0];
  const closed = o.status === 'cancelled' || o.status === 'refunded';
  if (closed) {
    // paid and closed before the sale was booked: nothing is in the books, so nothing is taken back
    if (saleBooked) postRefundJournal(db, { storeId, orderId, now });
    return null;
  }
  const saleDue = !!db.all(
    `SELECT 1 AS x FROM books_outbox WHERE order_id = ?1 AND kind = 'sale' LIMIT 1`,
    [orderId]
  )[0];
  // a refund alone never books the sale: a sale from before the switch or before the books belongs to step 2 (decision B2)
  if (!saleBooked && !saleDue) return null;
  const posted =
    saleDue &&
    Number(o.total) > 0 &&
    postOrderSaleJournal(db, { storeId, orderId, now, deferCodApply: true }).posted;
  if (!saleBooked && !posted) return null;
  replayRefundJournals(db, { storeId, orderId, now });
  // the parked courier cash last: it sees what the refunds left on 1020 (same order as repairMissingSaleJournals)
  return posted
    ? (postOrderSaleJournal(db, { storeId, orderId, now }).codReceiptApplyError ?? null)
    : null;
}

/** The entries of one claimed order and the end of its rows, in ONE transaction. Never throws: a failure stays on the row. */
export function settleBooksDue(
  db: SyncSql,
  storeId: string,
  orderId: string,
  now = Date.now()
): { ok: boolean; code?: string; error?: unknown } {
  takeMoneyAlerts();
  const fail = (code: string) =>
    db.run('UPDATE books_outbox SET last_code = ?1 WHERE order_id = ?2 AND due_at < ?3', [
      code,
      orderId,
      ALERT_AT,
    ]);
  try {
    const code = db.transactionSync(() => {
      // books switched off, or the plan has none: not booked from here, like the queued jobs (the hourly repair still books sales)
      const c =
        accountingOn(db, storeId) && !flagOn(db, PLAN_OFF)
          ? settleOrder(db, storeId, orderId, now)
          : null;
      if (c === null)
        db.run('DELETE FROM books_outbox WHERE order_id = ?1 AND due_at < ?2', [orderId, ALERT_AT]);
      else fail(c);
      // an entry that was trimmed to what the sale still holds: the queued job finds it posted and says nothing, so it is told here
      for (const x of takeMoneyAlerts())
        db.run(
          `INSERT INTO books_outbox (id, kind, order_id, created_at, due_at, last_code)
           VALUES (lower(hex(randomblob(16))), 'refund', ?1, ?2, ?3, ?4)`,
          [x.orderId, now, ALERT_AT, JSON.stringify(x)]
        );
      return c;
    });
    return code === null ? { ok: true } : { ok: false, code };
  } catch (e) {
    takeMoneyAlerts(); // alerts of entries that were rolled back
    const code = e instanceof MoneyError ? e.code : 'UNKNOWN';
    fail(code);
    // a money refusal says enough by its code; anything else would leave nobody able to see why the order is stuck
    return { ok: false, code, ...(e instanceof MoneyError ? {} : { error: e }) };
  }
}

type BooksAlert = Parameters<typeof queueMoneyAlert>[0];
interface BooksReport {
  /** present while the switch is on: whether the store's plan is known to have no books */
  booksPlanOff?: boolean;
  /** orders that failed 3 times or more and were not told in the last 24 hours */
  booksStuck?: Array<{ orderId: string; attempts: number; code: string }>;
  /** entries the alarm trimmed to what the sale still held */
  booksTrimmed?: Array<BooksAlert & { id: string }>;
}

/**
 * What the hourly job has to tell a person: the alarm cannot send an alert itself. It only READS. An alert counts as told when the
 * job confirms that it was delivered (`confirmBooksAlerts`), so one that was lost is in the next hour's report again.
 */
export function booksReport(db: SyncSql, now = Date.now()): BooksReport {
  const trimmed = db
    .all(
      'SELECT id, last_code FROM books_outbox WHERE due_at = ?1 ORDER BY created_at, id LIMIT ?2',
      [ALERT_AT, ALERTS_PER_RUN]
    )
    .map(r => ({ ...(JSON.parse(String(r.last_code)) as BooksAlert), id: r.id as string }));
  const on = booksSwitchOn(db);
  const stuck = on
    ? db
        .all(
          `SELECT order_id, MAX(attempts) AS attempts, MAX(last_code) AS code FROM books_outbox
            WHERE attempts >= ?1 GROUP BY order_id HAVING COALESCE(MAX(alerted_at), 0) <= ?2 ORDER BY MIN(created_at) LIMIT ?3`,
          [STUCK_AFTER, now - 24 * HOUR_MS, ALERTS_PER_RUN]
        )
        .map(r => ({
          orderId: r.order_id as string,
          attempts: Number(r.attempts),
          code: (r.code as string | null) ?? 'STOPPED_WHILE_POSTING',
        }))
    : [];
  return {
    ...(on ? { booksPlanOff: flagOn(db, PLAN_OFF) } : {}),
    ...(stuck.length > 0 ? { booksStuck: stuck } : {}),
    ...(trimmed.length > 0 ? { booksTrimmed: trimmed } : {}),
  };
}

/** The job delivered these alerts: a stuck order is quiet for 24 hours, a trimmed entry is told and done. */
export function confirmBooksAlerts(
  db: SyncSql,
  a: { stuckOrderIds: string[]; trimmedIds: string[] },
  now = Date.now()
): { confirmed: number } {
  let confirmed = 0;
  for (const orderId of a.stuckOrderIds)
    confirmed += db.run(
      'UPDATE books_outbox SET alerted_at = ?1 WHERE order_id = ?2 AND due_at < ?3',
      [now, orderId, ALERT_AT]
    ).changes;
  for (const id of a.trimmedIds)
    confirmed += db.run('DELETE FROM books_outbox WHERE id = ?1 AND due_at = ?2', [
      id,
      ALERT_AT,
    ]).changes;
  return { confirmed };
}
