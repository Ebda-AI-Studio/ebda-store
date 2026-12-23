/**
 * Closed-store purge (Ruling NZ-D15B, plan N-24): the ONE place a closed Durable Object store is ever physically wiped.
 * Orchestration only; every effect is a port, so the rules below are tested without a Worker, an R2 bucket or a Durable Object.
 *
 * Eligibility (clock = RETENTION_YEARS, config/retention.ts): a closed store is due 7 years after its LAST record that the law keeps:
 * its last fiscal document OR the last Ebda billing_event / instapay_receipt / manual_payment_claim of the store, whichever is
 * later; 90 days after closure when it has neither (no tax record to keep).
 * Per due store, in order, and any failure stops THAT store only:
 *   1. NOTICE: the owner is told, at least NOTICE_DAYS before the wipe (a store that has no contact is recorded as such and still
 *      waits the same days). A store is never wiped without a recorded notice that is NOTICE_DAYS old.
 *   2. EXPORT every fiscal record to the private archive (write-once: an existing archive is reused, never overwritten).
 *   3. VERIFY by reading the archive back: row count and sha256 must equal the manifest. Any mismatch aborts, alerts P1, deletes nothing.
 *   4. WIPE the Durable Object (it re-checks that it is closed and that its fiscal row count still equals the verified export),
 *      then TOMBSTONE the directory row (frees the slug; the platform billing records that reference it SURVIVE, see store-tombstone.ts).
 *      `wipeStartedAt` is written to the ledger BEFORE the wipe: a crash in between resumes at the wipe (an already-empty DO counts as wiped).
 * DRY RUN is the default: the whole flow runs through step 3 (the export is real and idempotent) and logs `dry_run_verified`; nothing
 * is wiped. The purge is held: it stays a dry run whatever the flag or the date says (PURGE_HELD).
 */
import { RETENTION_YEARS } from '../config/retention';

const DAY_MS = 86_400_000;
const PURGE_NO_FISCAL_DAYS = 90;
// pq-allow(unused-export): test seam, imported by tests/unit/closed-store-purge.test.ts
export const PURGE_NOTICE_DAYS = 30;
/** First 30 days after Ruling NZ-D15B (2026-11-24): dry run only, whatever the flag says. */
export const PURGE_DRY_RUN_UNTIL = Date.UTC(2026, 11, 24);

/**
 * The ONE definition of "a closed store the purge still owns" (platform D1 `stores`): soft-deleted, a Durable Object store, not yet
 * tombstoned. The purge job's listClosed and the super-admin closed-stores view both read it, so they can never disagree.
 */
export const CLOSED_STORES_WHERE_SQL = `"deleted_at" IS NOT NULL AND "storage_backend" = 'do' AND "slug" NOT LIKE '~purged~%'`;

export interface ClosedStore {
  storeId: string;
  /** epoch ms the store was deleted/closed */
  closedAt: number;
}
interface FiscalSummary {
  count: number;
  lastIssuedAt: number | null;
}
export interface ArchiveManifest {
  key: string;
  rows: number;
  sha256: string;
}
export interface PurgeLedger {
  /** the closure this ledger belongs to (a re-created store that closes again starts a new ledger) */
  closedAt?: number;
  noticeAt?: number;
  noticeOutcome?: 'sent' | 'no_contact';
  archive?: ArchiveManifest;
  /** written BEFORE the Durable Object wipe, so a crash mid-wipe is resumable */
  wipeStartedAt?: number;
  wipedAt?: number;
}
export interface PurgePorts {
  /** The next `limit` closed stores after `after`, oldest closing first (ties by id). */
  listClosed(after: ClosedStore | null, limit: number): Promise<ClosedStore[]>;
  fiscalSummary(storeId: string): Promise<FiscalSummary>;
  /** Latest created_at over the store's billing_events / instapay_receipts / manual_payment_claims (they outlive the store), or null. */
  platformRecordsLastAt(storeId: string): Promise<number | null>;
  ledger: {
    /** Per CLOSURE: a ledger of a different closure of the same store id is never returned. */
    get(s: ClosedStore): Promise<PurgeLedger>;
    put(s: ClosedStore, patch: Partial<PurgeLedger>): Promise<void>;
  };
  notifyOwner(s: ClosedStore, purgeAt: number): Promise<'sent' | 'no_contact'>;
  /** Write-once: when an archive exists for this store it is returned untouched. */
  exportFiscal(s: ClosedStore): Promise<ArchiveManifest>;
  readBack(key: string): Promise<{ rows: number; sha256: string } | null>;
  /** `resume`: a previous run started the wipe; an already-empty Durable Object counts as wiped. */
  wipe(storeId: string, expect: { fiscalDocuments: number; resume?: boolean }): Promise<void>;
  /** Deletes the payment-proof OBJECTS (receipt images, legacy claim proofs) of the store; runs BEFORE the tombstone, which clears the pointers. */
  deleteProofFiles(storeId: string): Promise<void>;
  /** Tombstones the directory row (never deletes it: billing records reference it). */
  deleteDirectory(storeId: string): Promise<void>;
  alert(title: string, body: string): Promise<unknown> | unknown;
  log(msg: string, fields?: Record<string, unknown>): void;
}

/** A stored ledger counts only for the closure it was written for (a store id that is re-created and closed again starts clean). */
export function ledgerForClosure(
  stored: PurgeLedger | null | undefined,
  s: ClosedStore
): PurgeLedger {
  return stored && stored.closedAt === s.closedAt ? stored : {};
}

type PurgeOutcome =
  | 'not_due'
  | 'notice_sent'
  | 'notice_would_send'
  | 'waiting_notice'
  | 'dry_run_verified'
  | 'dry_run_resume_paused'
  | 'purged'
  | 'aborted';
interface PurgeResult {
  storeId: string;
  outcome: PurgeOutcome;
  reason?: string;
}

const addYears = (t: number, years: number) => {
  const d = new Date(t);
  d.setUTCFullYear(d.getUTCFullYear() + years);
  return d.getTime();
};

/** When a closed store becomes purgeable (epoch ms): 7 years after the later of its last fiscal document and its last platform billing record. */
// pq-allow(unused-export): test seam, imported by tests/unit/closed-store-purge.test.ts
export function purgeDueAt(
  s: ClosedStore,
  fiscal: FiscalSummary,
  platformLastAt: number | null = null
): number {
  const last = Math.max(fiscal.lastIssuedAt ?? -Infinity, platformLastAt ?? -Infinity);
  return Number.isFinite(last)
    ? addYears(last, RETENTION_YEARS)
    : s.closedAt + PURGE_NO_FISCAL_DAYS * DAY_MS;
}

/** The purge deletes proof files and records: it stays a dry run whatever the flag says, until a recorded decision. */
const PURGE_HELD: boolean = true;

/** Live only with the explicit flag AND after the dry-run period AND when not held. */
export function purgeIsLive(env: { CLOSED_STORE_PURGE_LIVE?: string }, now: number): boolean {
  return !PURGE_HELD && env.CLOSED_STORE_PURGE_LIVE === 'true' && now >= PURGE_DRY_RUN_UNTIL;
}

// pq-allow(unused-export): test seam, imported by tests/unit/closed-store-purge.test.ts
export async function purgeOneClosedStore(
  p: PurgePorts,
  s: ClosedStore,
  now: number,
  live: boolean
): Promise<PurgeResult> {
  const abort = async (reason: string, alert = true): Promise<PurgeResult> => {
    p.log('[closed-store-purge] aborted', { storeId: s.storeId, reason });
    if (alert)
      await p.alert('Closed-store purge aborted, nothing deleted', `store ${s.storeId}: ${reason}`);
    return { storeId: s.storeId, outcome: 'aborted', reason };
  };
  try {
    const ledger = await p.ledger.get(s);
    // Turning live mode off pauses interrupted purges too. Don't inspect or export
    // the Durable Object: the previous live run may already have wiped it.
    if (!live && (ledger.wipeStartedAt !== undefined || ledger.wipedAt !== undefined)) {
      p.log('[closed-store-purge] DRY RUN: interrupted purge paused', {
        storeId: s.storeId,
        stage: ledger.wipedAt !== undefined ? 'finalization' : 'wipe',
      });
      return { storeId: s.storeId, outcome: 'dry_run_resume_paused' };
    }
    // a wiped store whose directory step failed last time: finish that step only (its DO can no longer be read)
    if (ledger.wipedAt) {
      await p.deleteProofFiles(s.storeId);
      await p.deleteDirectory(s.storeId);
      return { storeId: s.storeId, outcome: 'purged' };
    }
    // a crash between "wipe started" and "wiped": the archive was verified before, so resume at the wipe; an empty DO counts as wiped
    if (ledger.wipeStartedAt !== undefined && ledger.archive) {
      await p.wipe(s.storeId, { fiscalDocuments: ledger.archive.rows, resume: true });
      await p.ledger.put(s, { wipedAt: now });
      await p.deleteProofFiles(s.storeId);
      await p.deleteDirectory(s.storeId);
      return { storeId: s.storeId, outcome: 'purged' };
    }
    const fiscal = await p.fiscalSummary(s.storeId);
    const dueAt = purgeDueAt(s, fiscal, await p.platformRecordsLastAt(s.storeId));
    if (now < dueAt - PURGE_NOTICE_DAYS * DAY_MS) return { storeId: s.storeId, outcome: 'not_due' };

    // 1. notice, at least NOTICE_DAYS before the wipe
    if (ledger.noticeAt === undefined) {
      // A dry run has no external side effect (constitution 9: irreversible sends): it only says what it WOULD send, and
      // writes no noticeAt, so the first live run still sends the real notice.
      if (!live) {
        p.log('[closed-store-purge] DRY RUN: would notify the owner', {
          storeId: s.storeId,
          wipeNotBefore: new Date(Math.max(dueAt, now + PURGE_NOTICE_DAYS * DAY_MS)).toISOString(),
        });
        return { storeId: s.storeId, outcome: 'notice_would_send' };
      }
      const outcome = await p.notifyOwner(s, Math.max(dueAt, now + PURGE_NOTICE_DAYS * DAY_MS));
      await p.ledger.put(s, { noticeAt: now, noticeOutcome: outcome });
      return { storeId: s.storeId, outcome: 'notice_sent' };
    }
    if (now < dueAt || now < ledger.noticeAt + PURGE_NOTICE_DAYS * DAY_MS)
      return { storeId: s.storeId, outcome: 'waiting_notice' };

    // 2. export (write-once) and 3. read-back verification
    const manifest = ledger.archive ?? (await p.exportFiscal(s));
    if (!ledger.archive) await p.ledger.put(s, { archive: manifest });
    if (manifest.rows !== fiscal.count && fiscal.count > 0)
      return abort(`export has ${manifest.rows} rows, the store holds ${fiscal.count}`);
    const back = await p.readBack(manifest.key);
    if (!back) return abort(`archive ${manifest.key} cannot be read back`);
    if (back.rows !== manifest.rows || back.sha256 !== manifest.sha256)
      return abort(
        `archive read-back mismatch: rows ${back.rows}/${manifest.rows}, sha256 ${back.sha256 === manifest.sha256 ? 'equal' : 'DIFFERENT'}`
      );

    if (!live) {
      p.log('[closed-store-purge] DRY RUN: would wipe', {
        storeId: s.storeId,
        rows: manifest.rows,
        archive: manifest.key,
      });
      return { storeId: s.storeId, outcome: 'dry_run_verified' };
    }

    // 4. wipe, then the directory
    await p.ledger.put(s, { wipeStartedAt: now });
    await p.wipe(s.storeId, { fiscalDocuments: fiscal.count });
    await p.ledger.put(s, { wipedAt: now });
    await p.deleteProofFiles(s.storeId);
    await p.deleteDirectory(s.storeId);
    p.log('[closed-store-purge] purged', { storeId: s.storeId, rows: manifest.rows });
    return { storeId: s.storeId, outcome: 'purged' };
  } catch (err) {
    return abort(`unexpected failure: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Closed stores per run: a few calls each, far inside the 10,000 subrequests one Worker run may make. */
const PURGE_PAGE = 500;

/**
 * One page of closed stores. `next` is where the following run must start, or null when the list ended. A store kept for its tax
 * documents stays on the list for years, so the page moves past it: a fixed "oldest 500" would hide every store closed later.
 */
export async function runClosedStorePurge(
  p: PurgePorts,
  opts: { now: number; live: boolean; after?: ClosedStore | null; acted?: number }
): Promise<{ results: PurgeResult[]; next: ClosedStore | null; acted: number }> {
  const page = await p.listClosed(opts.after ?? null, PURGE_PAGE);
  const results: PurgeResult[] = [];
  // Reading on must not do more in one night than one page ever could. `acted` counts the stores of this night that were wiped or
  // got their notice; past one page of them, the rest of the night is a dry run and the next night goes on. An abort counts too,
  // because the wipe itself may have happened before it.
  let acted = opts.acted ?? 0;
  for (const s of page) {
    const live = opts.live && acted < PURGE_PAGE;
    const r = await purgeOneClosedStore(p, s, opts.now, live);
    if (live && ['purged', 'aborted', 'notice_sent'].includes(r.outcome)) acted += 1;
    results.push(r);
  }
  return { results, next: page.length < PURGE_PAGE ? null : page[page.length - 1]!, acted };
}
