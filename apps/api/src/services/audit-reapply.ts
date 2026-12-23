/**
 * Re-apply audit rows that could not be written (parked by audit-sink.ts at R2 `audit-dead-letter/<id>.json`).
 *
 * The parked file may be the ONLY copy of the row, so this never deletes or changes it. A row lands at most once per home: its
 * id is fixed, both homes (the store's Durable Object, the platform D1) are asked first, only a missing home is written, and
 * both writes are idempotent on the id (two runs at the same moment still leave one row). Each home is handled on its own, so a
 * closed store does not keep the platform copy of an impersonated row from landing. A row older than the audit log's own
 * retention is refused: it may have been written and archived already, and would come back as a second copy.
 *
 * A person erased since the row was parked stays erased: what the erasure removes from a written row is removed here first.
 *
 * The answer carries ids, the action name and the outcome only: a row holds an IP, a user agent and free-form details.
 */
import { cfBindings } from '../cf/bindings';
import { redactErasedUserDetails } from '../lib/audit-meta-redact';
import logger from '../lib/logger';
import { AppError } from '../middleware/error-handler';
import {
  applyAuditRetry,
  auditTargets,
  isAuditWriteRetry,
  userWasErased,
  type AuditRow,
} from './audit-sink';

const AUDIT_DEAD_LETTER_PREFIX = 'audit-dead-letter/';
/** Files per call: each one costs a few reads and writes, and the caller pages with the cursor. */
// pq-allow(unused-export): test seam, imported by tests/unit/audit-reapply.test.ts
export const AUDIT_REAPPLY_PAGE = 20;
/** The archive job's RETENTION_DAYS (lib/inngest/functions/audit-log-archive.ts); a test keeps the two equal. */
// pq-allow(unused-export): test seam, imported by tests/unit/audit-reapply.test.ts
export const AUDIT_REAPPLY_MAX_AGE_DAYS = 90;

type Leg = 'do' | 'd1';
type ReapplyOutcome =
  /** Dry run: at least one home misses the row. */
  | 'would_apply'
  /** Every missing home was written now and read back. */
  | 'applied'
  /** One home was written, another refused: see `failedHomes`. */
  | 'partly_applied'
  /** Every home already has it: nothing written. */
  | 'already_there'
  /** A different row holds this id: nothing written, a person must look. */
  | 'conflict'
  /** Older than the audit log keeps rows: it may be in the archive already, a person must look. */
  | 'too_old'
  /** The store was deleted (or is unknown): its purge removed this data, so nothing is written back. */
  | 'store_deleted'
  /** The file is not a parked audit row. */
  | 'unreadable'
  /** No home could be written or read (for example a closed store). The file stays for the next run. */
  | 'failed';

interface LegsResult {
  outcome: ReapplyOutcome;
  /** The homes that miss the row (dry run) or were written (apply). */
  homes: Leg[];
  /** The homes that refused a read or a write. */
  failedHomes: Leg[];
}

interface ReapplyItem extends LegsResult {
  id: string;
  action: string | null;
  storeId: string | null;
}

interface ReapplyResult {
  apply: boolean;
  items: ReapplyItem[];
  nextCursor: string | null;
}

interface DeadLetterBucket {
  get(key: string): Promise<{ text(): Promise<string> } | null>;
  list(o: {
    prefix: string;
    cursor?: string;
    limit?: number;
  }): Promise<{ objects: Array<{ key: string }>; truncated: boolean; cursor?: string }>;
}

function bucket(): DeadLetterBucket {
  const r2 = cfBindings()?.STORE_BACKUPS as DeadLetterBucket | undefined;
  if (!r2) throw new AppError(503, 'STORAGE_UNAVAILABLE', 'The private bucket is not available');
  return r2;
}

const keyOf = (id: string) => `${AUDIT_DEAD_LETTER_PREFIX}${id}.json`;
const idOf = (key: string) => key.slice(AUDIT_DEAD_LETTER_PREFIX.length).replace(/\.json$/, '');
const only = (outcome: ReapplyOutcome): LegsResult => ({ outcome, homes: [], failedHomes: [] });

function parseRow(id: string, text: string): AuditRow | null {
  try {
    const row = JSON.parse(text) as AuditRow;
    const ok =
      isAuditWriteRetry({ kind: 'audit-write-retry', row }) &&
      row.id === id &&
      typeof row.resourceType === 'string' &&
      Number.isFinite(row.createdAt);
    return ok ? row : null;
  } catch {
    return null;
  }
}

/**
 * The row without what an erasure removes, when the person who acted or the person it is about was erased meanwhile: the
 * actor id, IP, user agent and the direct identifiers in the details. The target id stays, as it does on every written row
 * (erasure-classification.json `reviewedNotPii`).
 */
async function withoutErasedPeople(row: AuditRow): Promise<AuditRow> {
  const actorErased = !!row.userId && (await userWasErased(row.userId));
  const targetErased = !!row.resourceId && (await userWasErased(row.resourceId));
  if (!actorErased && !targetErased) return row;
  return {
    ...row,
    userId: actorErased ? null : row.userId,
    ip: null,
    userAgent: null,
    details: redactErasedUserDetails(row.details),
  };
}

/** The homes of this row, and those that cannot be decided (Postgres is gone: such a row is never written to a guess). */
async function homesOf(row: AuditRow): Promise<{ legs: Leg[]; failed: Leg[] }> {
  const own: Leg = row.storeId ? 'do' : 'd1';
  try {
    const targets = await auditTargets(row);
    return {
      legs: targets.filter((t): t is Leg => t !== 'pg'),
      failed: targets.includes('pg') ? [own] : [],
    };
  } catch (err) {
    logger.warn({ err, auditId: row.id }, '[audit] re-apply: home not decided');
    const impersonated =
      typeof (row.details as { impersonatedBy?: unknown } | null)?.impersonatedBy === 'string';
    return { legs: row.storeId && impersonated ? ['d1'] : [], failed: [own] };
  }
}

/**
 * True only for a store the platform directory lists as not deleted. A deleted store's purge took the actor, IP, browser and
 * details out of its platform rows and nothing would take them out again. A store that is only closed is still standing.
 */
async function storeStands(storeId: string): Promise<boolean> {
  const { d1All } = await import('./platform/billing-d1.js');
  const rows = await d1All<{ deleted_at: number | null }>(
    'SELECT deleted_at FROM stores WHERE id = ?1',
    storeId
  );
  return rows.length === 1 && rows[0].deleted_at === null;
}

/** Is this row in that home already, and is it the same row? */
async function lookUp(leg: Leg, row: AuditRow): Promise<'missing' | 'same' | 'different'> {
  let found: { action: string; type: string } | undefined;
  if (leg === 'd1') {
    const { d1All } = await import('./platform/billing-d1.js');
    [found] = await d1All<{ action: string; type: string }>(
      'SELECT action, target_type AS type FROM platform_audit_log WHERE id = ?1',
      row.id
    );
  } else {
    const { storeDb } = await import('../lib/repo-factory.js');
    const db = (await storeDb(row.storeId!)) as unknown as {
      auditLog: {
        findFirst(a: unknown): Promise<{ action: string; resourceType: string } | null>;
      };
    };
    const hit = await db.auditLog.findFirst({ where: { id: row.id, storeId: row.storeId } });
    if (hit) found = { action: hit.action, type: hit.resourceType };
  }
  if (!found) return 'missing';
  return found.action === row.action && found.type === row.resourceType ? 'same' : 'different';
}

async function writeOne(leg: Leg, row: AuditRow): Promise<boolean> {
  const wrote = await applyAuditRetry(
    { kind: 'audit-write-retry', row, only: [leg] },
    { pgInsert: () => Promise.reject(new Error('no Postgres home')) }
  );
  return wrote === 'done' && (await lookUp(leg, row)) === 'same';
}

async function reapplyOne(parked: AuditRow, apply: boolean): Promise<LegsResult> {
  if (parked.createdAt < Date.now() - AUDIT_REAPPLY_MAX_AGE_DAYS * 86_400_000)
    return only('too_old');
  // a directory that cannot be read throws: the row is reported as failed and nothing is written
  if (parked.storeId && !(await storeStands(parked.storeId))) return only('store_deleted');
  const { legs, failed } = await homesOf(parked);
  const missing: Leg[] = [];
  for (const leg of legs) {
    try {
      const at = await lookUp(leg, parked);
      if (at === 'different') return only('conflict');
      if (at === 'missing') missing.push(leg);
    } catch (err) {
      logger.warn({ err, auditId: parked.id, leg }, '[audit] re-apply: home not readable');
      failed.push(leg);
    }
  }
  if (!missing.length)
    return { ...only(failed.length ? 'failed' : 'already_there'), failedHomes: failed };
  if (!apply) return { outcome: 'would_apply', homes: missing, failedHomes: failed };

  const row = await withoutErasedPeople(parked);
  const written: Leg[] = [];
  for (const leg of missing) {
    const ok = await writeOne(leg, row).catch(err => {
      logger.warn({ err, auditId: row.id, leg }, '[audit] re-apply: home not written');
      return false;
    });
    (ok ? written : failed).push(leg);
  }
  const outcome = !failed.length ? 'applied' : written.length ? 'partly_applied' : 'failed';
  return { outcome, homes: written, failedHomes: failed };
}

/** One id, or one page of every parked row. Writes only when `apply` is true. */
export async function reapplyParkedAuditRows(opts: {
  apply: boolean;
  id?: string;
  cursor?: string;
}): Promise<ReapplyResult> {
  const r2 = bucket();
  let keys: string[];
  let nextCursor: string | null = null;
  if (opts.id) {
    keys = [keyOf(opts.id)];
  } else {
    const page = await r2.list({
      prefix: AUDIT_DEAD_LETTER_PREFIX,
      cursor: opts.cursor,
      limit: AUDIT_REAPPLY_PAGE,
    });
    keys = page.objects.map(o => o.key);
    nextCursor = page.truncated ? (page.cursor ?? null) : null;
  }

  const items: ReapplyItem[] = [];
  for (const key of keys) {
    const id = idOf(key);
    let row: AuditRow | null = null;
    let result: LegsResult;
    try {
      const file = await r2.get(key);
      if (!file && opts.id) throw new AppError(404, 'NOT_FOUND', 'No parked audit row has this id');
      row = file ? parseRow(id, await file.text()) : null;
      result = row ? await reapplyOne(row, opts.apply) : only('unreadable');
    } catch (err) {
      if (err instanceof AppError && err.statusCode === 404 && !row) throw err;
      // one bad row never stops the page
      logger.warn({ err, auditId: id }, '[audit] re-apply failed');
      result = only('failed');
    }
    items.push({ id, action: row?.action ?? null, storeId: row?.storeId ?? null, ...result });
  }
  return { apply: opts.apply, items, nextCursor };
}
