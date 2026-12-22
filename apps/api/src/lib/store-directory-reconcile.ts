/**
 * Store-directory reconciler (security review of #384): repairs D1 `stores` drift from Postgres, fail-closed.
 *
 * Cost: two reads of the `ebda_store_directory` definer (all stores incl. deleted, and live stores) plus ONE SELECT of D1;
 * a per-store read-back happens only for a store that DIFFERS. Runs hourly from the existing cron (cf/cron.ts).
 *
 * Rules, per store (Postgres = committed truth, D1 = what lookups read):
 *   - in Postgres, missing from D1            -> sync it in (corrected)
 *   - in D1, gone from Postgres               -> delete the D1 row (corrected)
 *   - `storage_backend = 'do'` rows (Ruling NZ-D14): D1 + the DO own them and Postgres is stale by design, so Postgres NEVER overwrites
 *       one, but the RESTRICTIVE direction is applied: a Postgres row that is inactive / deleted closes the D1 row (status and
 *       deleted_at only) and alerts. `suspended` is the exception (PAY-REOPENS-NOW-1222): a copy may be older than a payment, so it
 *       is never written to D1; it is alerted. A Postgres row that is ABSENT for a `do` store is alert-only, never a delete
 *   - differs in slug / status / plan / has-domain / has-pending-domain / deleted:
 *       D1 LESS restrictive than Postgres (e.g. D1 active, Postgres suspended or deleted) -> sync from Postgres (corrected)
 *       D1 MORE restrictive than Postgres (D1 suspended or deleted, Postgres active)    -> KEEP D1 (a store is never
 *       re-opened by a repair), record it as `keptRestrictive` and alert for a human to rule on
 * Every correction and every kept-restrictive case is logged and alerted.
 *
 * NEON-ZERO (Ruling NZ-C-10): with no Postgres (no Postgres binding, or the directory read fails) the Postgres side is SKIPPED, never
 * thrown: the tick reconciles D1 against each `do` store's own StoreDO instead (slug and status of the DO record vs the D1 row). The
 * same restrictive rule applies: a DO that is stricter than D1 closes the D1 row (status only), anything else is alert-only. A DO
 * that still says `suspended` for a store D1 has open is a copy that missed the reopening: D1's status and reasons are pushed to the
 * DO (in both ticks). A DO that cannot be read is alert-only. The report says `postgresSkipped`. Cost if wrong: a Postgres outage silences the Postgres
 * drift repair for that tick (it runs again the next hour).
 */
import { tombstoneStoreDirectoryRow } from './store-directory-tombstone';
import { storeDirectory, withStore } from '@ebda/database';
import { hasStoresOnBackend } from './store-backend';
import logger from './logger';
import { sendAlert } from '../services/alerts.service';
import { cfBindings } from '../cf/bindings';
import { syncStoreDirectoryFromPg } from './store-directory-sync';
import { copyStoreSettings, storeDb } from './repo-factory';

interface D1Row {
  id: string;
  slug: string;
  status: string;
  plan: string;
  domain: string | null;
  pending_domain: string | null;
  has_domain: number;
  has_pending_domain: number;
  deleted: number;
  backend: string;
  name: string;
  name_ar: string | null;
  template: string | null;
  look: string | null;
  billing_suspended_reason?: string | null;
}
interface D1Like {
  prepare(sql: string): {
    bind(...v: unknown[]): {
      all<T>(): Promise<{ results?: T[] }>;
      run(): Promise<unknown>;
    };
  };
}

/** Higher = more restrictive. `deleted` beats every status. */
const RANK: Record<string, number> = { active: 0, inactive: 1, suspended: 2 };
const restrictiveness = (status: string, deleted: boolean): number =>
  deleted ? 99 : (RANK[status] ?? 99);

/** Close a `do` row in the restrictive direction only: status and deleted_at, nothing else. */
class NoPostgresStores extends Error {}

async function closeDoRow(
  d1: D1Like,
  row: D1Row,
  pgStatus: string,
  pgDeleted: boolean,
  report: ReconcileReport
): Promise<void> {
  // The statement decides on the status D1 holds NOW, not the one read at the start of the tick: the only status a repair writes is
  // `inactive` over `active`. So it never suspends a store (a payment may be newer than the copy) and never loosens one.
  const deletedAt = pgDeleted && !row.deleted ? Date.now() : null;
  await d1
    .prepare(
      `UPDATE "stores" SET "status" = CASE WHEN ? = 'inactive' AND "status" = 'active' THEN 'inactive' ELSE "status" END, "deleted_at" = COALESCE("deleted_at", ?) WHERE "id" = ? AND "storage_backend" = 'do'`
    )
    .bind(pgStatus, deletedAt, row.id)
    .run();
  await purgeRepaired(row, report);
}

/** The ONE late read of a directory row: what a repair decides on, after whatever landed since the start of the tick. */
async function directoryRow(d1: D1Like, id: string) {
  const { results } = await d1
    .prepare(
      'SELECT name, name_ar, template, look, plan, status, billing_suspended_reason, platform_suspended_reason FROM stores WHERE id = ? AND deleted_at IS NULL'
    )
    .bind(id)
    .all<
      Pick<
        D1Row,
        'name' | 'name_ar' | 'template' | 'look' | 'plan' | 'status' | 'billing_suspended_reason'
      > & { platform_suspended_reason: string | null }
    >();
  return results?.[0];
}

/**
 * The DO copy and D1 disagree on whether the store is suspended: D1 is read again (after the payment or the admin that may have just
 * landed) and, when they still disagree, the copy is corrected from it, in either direction. D1 is never written, so a paid store
 * stays open, a suspension closes the shop and a bill pause keeps its reason.
 */
async function healSuspendedCopy(
  d1: D1Like,
  row: D1Row,
  doStatus: string,
  report: ReconcileReport,
  repair: MirrorRepair,
  doRecord: DoRecord
): Promise<void> {
  try {
    const now = await directoryRow(d1, row.id);
    if (!now || (now.status === 'suspended') === (doStatus === 'suspended')) return;
    await repair(row.id, {
      status: now.status,
      billingSuspendedReason: now.billing_suspended_reason ?? null,
      platformSuspendedReason: now.platform_suspended_reason ?? null,
    });
    // The DO drops a status older than the one it holds and still answers ok: read it back, so a D1 revision that fell behind (a
    // restore) is reported and not counted as repaired.
    const after = await doRecord(row.id);
    if (after && (after.status === 'suspended') !== (now.status === 'suspended')) {
      report.alertOnly.push({
        id: row.id,
        why: `the DO still says ${after.status} after a re-push of D1's ${now.status}: check stores.status_revision`,
      });
      return;
    }
    report.corrected.push({
      id: row.id,
      why: `the DO said ${doStatus}, D1 says ${now.status}: copy re-pushed from D1`,
    });
  } catch (err) {
    report.alertOnly.push({
      id: row.id,
      why: `the DO says ${doStatus}, D1 says otherwise about the suspension, and the copy could not be repaired: ${(err as Error).message}`,
    });
  }
}

/**
 * A repaired shop must stop being served from its old state at once (Ruling RESOLVE-SWR-2): the repairs write D1 directly, so
 * they clear the read caches themselves, by the address the row HAD (a deleted store can no longer be looked up by id).
 * Retried once; the next tick sees no drift any more, so a failure goes into this tick's P1 alert and never stops it.
 */
async function purgeRepaired(row: D1Row, report: ReconcileReport): Promise<void> {
  const bust = async () => {
    const { bustStoreCaches } = await import('../services/store.service.js');
    await bustStoreCaches(row.id, row.slug, row.domain);
  };
  await bust()
    .catch(bust)
    .catch(err =>
      report.alertOnly.push({
        id: row.id,
        why: `repaired, but its cached pages could not be purged (2 tries): ${(err as Error).message}`,
      })
    );
}

export interface ReconcileReport {
  checked: number;
  corrected: Array<{ id: string; why: string }>;
  keptRestrictive: Array<{ id: string; why: string }>;
  /** `do` stores Postgres does not know: reported, never deleted. */
  alertOnly: Array<{ id: string; why: string }>;
  /** True when the Postgres side was skipped (no Postgres): the DO side ran instead. */
  postgresSkipped?: boolean;
}

/** One `do` store's DO record, or null when the DO has none. Throws when the DO cannot be read. */
type DoRecord = (id: string) => Promise<{
  slug: string;
  status: string;
  /** The mirror columns D1 and the DO's `store_profile` both carry (Ruling NZ-D8). Absent = not compared. */
  name?: string;
  nameAr?: string | null;
  template?: string | null;
  look?: string | null;
  /** Entitlement copies (Ruling B1-PLAN-SOT-1): D1 is the authority, a stale DO copy is re-pushed. Absent = not compared. */
  plan?: string;
  billingSuspendedReason?: string | null;
} | null>;
const readDoRecord: DoRecord = async id => {
  const r = await (
    await storeDb(id)
  ).store.findUnique({
    where: { id },
    select: {
      slug: true,
      status: true,
      name: true,
      nameAr: true,
      template: true,
      look: true,
      plan: true,
      billingSuspendedReason: true,
    },
  });
  return r
    ? {
        slug: r.slug,
        status: String(r.status),
        name: r.name,
        nameAr: r.nameAr ?? null,
        template: r.template ? String(r.template) : null,
        look: r.look ?? null,
        plan: String(r.plan),
        billingSuspendedReason: r.billingSuspendedReason ?? null,
      }
    : null;
};

/**
 * D1 `stores` owns template / look / name / nameAr of a `do` store and the DO's `store_profile` holds a COPY (Ruling NZ-D8:
 * one writer, `storeUpdateOnDo` writes D1 first, then the DO). A DO copy that failed leaves D1 ahead and fails the request
 * (the retry converges), but nothing detected a copy nobody retried. Push D1's value to the DO and report it.
 */
type MirrorRepair = (id: string, fields: Record<string, unknown>) => Promise<void>;
function mirrorDrift(
  row: Pick<D1Row, 'name' | 'name_ar' | 'template' | 'look' | 'plan' | 'billing_suspended_reason'>,
  rec: NonNullable<Awaited<ReturnType<DoRecord>>>
): Record<string, string | null> {
  const drift: Record<string, string | null> = {};
  // Ruling B1-PLAN-SOT-1: the plan tier and the billing suspension are ENTITLEMENT copies (NEVER-stale). A missed
  // `syncStoreEntitlement` left ameliaaurum's DO on `professional` while D1 (and its Business subscription) said enterprise;
  // nothing re-pushed it. D1 wins, both directions (a stale higher copy would fail open, a stale lower one locks paid features).
  if (rec.plan !== undefined && row.plan && rec.plan !== row.plan) drift.plan = row.plan;
  if (
    rec.billingSuspendedReason !== undefined &&
    row.billing_suspended_reason !== undefined &&
    (rec.billingSuspendedReason ?? null) !== (row.billing_suspended_reason ?? null)
  )
    drift.billingSuspendedReason = row.billing_suspended_reason ?? null;
  if (rec.name !== undefined && rec.name !== row.name) drift.name = row.name;
  if (rec.nameAr !== undefined && (rec.nameAr ?? null) !== (row.name_ar ?? null))
    drift.nameAr = row.name_ar ?? null;
  if (rec.template !== undefined && (rec.template ?? null) !== (row.template ?? null))
    drift.template = row.template;
  if (rec.look !== undefined && (rec.look ?? null) !== (row.look ?? null))
    drift.look = row.look ?? null;
  return drift;
}

/**
 * The default DO mirror repair: push D1's values to the DO, then, when an ENTITLEMENT copy moved (plan, billing suspension),
 * drop the cached feature map + public store payloads at once (NEVER-stale class, Ruling B1-PLAN-SOT-1): a repaired plan
 * must not wait out the feature cache TTL.
 */
// pq-allow(unused-export): test seam, imported by tests/unit/store-mirror-repair-invalidates.test.ts
export const repairDoMirror: MirrorRepair = async (id, fields) => {
  await copyStoreSettings(id, fields);
  if (!('plan' in fields || 'billingSuspendedReason' in fields)) return;
  const invalidate = async () => {
    const { featureService } = await import('../services/feature.service.js');
    await featureService.invalidateCache(id); // feature cache first, then the public payloads (issue 2172's order)
    const { bustStoreCachesById } = await import('../services/store.service.js');
    await bustStoreCachesById(id);
  };
  // The copy already landed, so the next tick sees no drift: a failed invalidation would leave a stale entitlement in the
  // cache until its TTL with nothing raised. Retry once, then throw: the reconciler reports it (P1 alert-only row).
  try {
    await invalidate();
  } catch {
    try {
      await invalidate();
    } catch (err) {
      throw new Error(
        `DO copy re-pushed but the entitlement caches could not be cleared (2 tries): ${(err as Error).message}`
      );
    }
  }
};

const DO_READ_CONCURRENCY = 8;

/** D1 vs each live `do` store's own DO (the only reconciliation possible without Postgres). */
async function reconcileDoSide(
  d1: D1Like,
  rows: D1Row[],
  report: ReconcileReport,
  doRecord: DoRecord,
  repair: MirrorRepair,
  /** In the Postgres tick the status of a `do` row is already reconciled against Postgres: only a stale `suspended` copy is healed. */
  mirrorOnly = false
): Promise<void> {
  // Sentry EBDA-API-1M (N+1 in the hourly cron): every `do` store is its OWN database, so its record cannot join one query; but one
  // read per store ran back to back (~160 ms each, seconds of cron). Read them with bounded concurrency FIRST; the decisions below
  // stay sequential and in row order, so the report is unchanged. The fresh re-read before a repair stays a live read.
  const todo = rows.filter(r => r.backend === 'do' && !r.deleted);
  const records = new Map<string, { rec: Awaited<ReturnType<DoRecord>> } | { err: unknown }>();
  let nextRead = 0;
  const readWorker = async (): Promise<void> => {
    for (;;) {
      const row = todo[nextRead++];
      if (!row) return;
      try {
        records.set(row.id, { rec: await doRecord(row.id) });
      } catch (err) {
        records.set(row.id, { err });
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(DO_READ_CONCURRENCY, todo.length || 1) }, readWorker)
  );
  for (const row of rows) {
    if (row.backend !== 'do' || row.deleted) continue;
    if (!mirrorOnly) report.checked++;
    let rec: Awaited<ReturnType<DoRecord>>;
    try {
      const got = records.get(row.id)!;
      if ('err' in got) throw got.err;
      rec = got.rec;
    } catch (err) {
      report.alertOnly.push({
        id: row.id,
        why: `StoreDO could not be read: ${(err as Error).message}`,
      });
      continue;
    }
    if (!rec) {
      report.alertOnly.push({ id: row.id, why: 'do store has no StoreDO record' });
      continue;
    }
    // Status and both reasons go in ONE push, before the mirror below: clearing only the billing reason would leave the copy
    // suspended with no reason at all, which reads as our own suspension (`heldByPlatform`).
    const staleSuspension = (rec.status === 'suspended') !== (row.status === 'suspended');
    if (staleSuspension) await healSuspendedCopy(d1, row, rec.status, report, repair, doRecord);
    let drift = mirrorDrift(row, rec);
    if (Object.keys(drift).length > 0) {
      try {
        // The D1 snapshot is from the start of the tick: a merchant edit since then must not be overwritten on the DO with
        // the older value (nor raise a false alert). Re-read the DO, then the ONE D1 row (the authority, read last), right before repairing and compare
        // again; a changed or already-converged store is skipped. Residual: an edit between this re-read and the push.
        const freshRec = await doRecord(row.id);
        const fresh = await directoryRow(d1, row.id);
        drift = fresh && freshRec ? mirrorDrift(fresh, freshRec) : {};
        // never alone over a suspended copy (see above); if the push above failed, the next tick repeats it
        if (staleSuspension) delete drift.billingSuspendedReason;
        if (Object.keys(drift).length > 0) {
          await repair(row.id, drift);
          report.corrected.push({
            id: row.id,
            why: `DO copy re-pushed from D1 (${Object.keys(drift).join(', ')})`,
          });
        }
      } catch (err) {
        report.alertOnly.push({
          id: row.id,
          why: `DO copy differs from D1 (${Object.keys(drift).join(', ')}) and could not be repaired: ${(err as Error).message}`,
        });
      }
    }
    if (mirrorOnly) continue;
    if (rec.slug !== row.slug) {
      report.alertOnly.push({ id: row.id, why: `slug differs (D1 ${row.slug}, DO ${rec.slug})` });
    }
    if (!staleSuspension && rec.status !== row.status) {
      if (restrictiveness(rec.status, false) > restrictiveness(row.status, false)) {
        await closeDoRow(d1, row, rec.status, false, report);
        report.corrected.push({ id: row.id, why: `D1 closed to match the DO (${rec.status})` });
      } else {
        report.keptRestrictive.push({
          id: row.id,
          why: `D1 ${row.status} is stricter than the DO ${rec.status}`,
        });
      }
    }
  }
}

export async function reconcileStoreDirectory(
  deps: {
    d1?: D1Like;
    pgAll?: () => Promise<
      Array<{
        id: string;
        slug: string;
        status: string;
        plan: string;
        hasDomain: boolean;
        hasPendingDomain: boolean;
      }>
    >;
    pgLive?: () => Promise<Array<{ id: string }>>;
    sync?: (id: string) => Promise<void>;
    /** Postgres domain / pending_domain VALUES of one store, read back only for a store that has one (Ruling NZ-D18). */
    pgDomains?: (id: string) => Promise<{ domain: string | null; pendingDomain: string | null }>;
    alert?: (title: string, body: string) => Promise<unknown> | unknown;
    /** Test seam: one `do` store's StoreDO record (slug, status, mirror columns). */
    doRecord?: DoRecord;
    /** Test seam: push D1's mirror values to the store's DO (default: `repairDoMirror`). */
    repairMirror?: MirrorRepair;
  } = {}
): Promise<ReconcileReport> {
  const d1 =
    deps.d1 ??
    ((cfBindings() as { PLATFORM_DB?: D1Like } | undefined)?.PLATFORM_DB as D1Like | undefined);
  const report: ReconcileReport = { checked: 0, corrected: [], keptRestrictive: [], alertOnly: [] };
  if (!d1) return report;
  const sync = deps.sync ?? syncStoreDirectoryFromPg;
  const alert =
    deps.alert ??
    ((title: string, body: string) =>
      sendAlert({ level: 'p1', source: 'store-directory-reconcile', title, body }));
  const pgAll =
    deps.pgAll ??
    (async () =>
      (await storeDirectory(undefined, { includeDeleted: true, postgresOnly: true })).map(s => ({
        id: s.id,
        slug: s.slug,
        status: s.status,
        plan: s.plan,
        hasDomain: s.hasDomain,
        hasPendingDomain: s.hasPendingDomain,
      })));
  const pgDomains =
    deps.pgDomains ??
    (async (id: string) => {
      const r = await withStore(id, tx =>
        tx.store.findUnique({ where: { id }, select: { domain: true, pendingDomain: true } })
      );
      return { domain: r?.domain ?? null, pendingDomain: r?.pendingDomain ?? null };
    });
  const lc = (v: string | null | undefined) => (v ? v.toLowerCase() : null);
  /** The directory definer only says WHETHER a store has a domain, so a domain moved A -> B keeps both flags: compare the VALUES. */
  const domainsDiffer = async (id: string, row: D1Row, pgHas: boolean): Promise<boolean> => {
    if (!pgHas && !row.domain && !row.pending_domain) return false;
    const pd = await pgDomains(id);
    return lc(pd.domain) !== lc(row.domain) || lc(pd.pendingDomain) !== lc(row.pending_domain);
  };
  const pgLive = deps.pgLive ?? (async () => storeDirectory(undefined, { postgresOnly: true }));
  const d1Select = `SELECT id, slug, status, plan, lower(domain) AS domain, lower(pending_domain) AS pending_domain, (domain IS NOT NULL) AS has_domain, (pending_domain IS NOT NULL) AS has_pending_domain,
              (deleted_at IS NOT NULL) AS deleted, storage_backend AS backend, name, name_ar, template, look, billing_suspended_reason FROM stores`;
  let all: Awaited<ReturnType<typeof pgAll>>;
  let live: Awaited<ReturnType<typeof pgLive>>;
  try {
    // Ruling NZ-PG-8: no `pg` store in the D1 directory = there is no Postgres side to compare, and Postgres may be gone:
    // the cron must not open a connection for it.
    if (!deps.pgAll && !(await hasStoresOnBackend('pg'))) throw new NoPostgresStores();
    [all, live] = await Promise.all([pgAll(), pgLive()]);
  } catch (err) {
    // No Postgres: reconcile D1 against the StoreDOs and never throw (see the header).
    if (err instanceof NoPostgresStores)
      logger.info('[store-directory] no Postgres store: reconciling D1 against the StoreDOs only');
    else
      logger.warn(
        { err },
        '[store-directory] Postgres directory unavailable: reconciling D1 against the StoreDOs only'
      );
    report.postgresSkipped = true;
    const { results: d1Rows } = await d1.prepare(d1Select).bind().all<D1Row>();
    await reconcileDoSide(
      d1,
      d1Rows ?? [],
      report,
      deps.doRecord ?? readDoRecord,
      deps.repairMirror ?? repairDoMirror
    );
    await finish(report, alert);
    return report;
  }
  const liveIds = new Set(live.map(s => s.id));
  const { results } = await d1.prepare(d1Select).bind().all<D1Row>();
  const d1ById = new Map((results ?? []).map(r => [r.id, r]));
  const pgIds = new Set(all.map(s => s.id));
  report.checked = all.length;

  for (const s of all) {
    const pgDeleted = !liveIds.has(s.id);
    const row = d1ById.get(s.id);
    if (row?.backend === 'do') {
      // D1 + the DO own it (plan N-22): never overwritten from Postgres, but a stricter Postgres state is applied (NZ-D14).
      if (restrictiveness(s.status, pgDeleted) > restrictiveness(row.status, !!row.deleted)) {
        if (s.status === 'suspended' && !pgDeleted) {
          report.alertOnly.push({
            id: s.id,
            why: `Postgres says suspended, D1 says ${row.status}: left as it is (a copy never suspends a store)`,
          });
          continue;
        }
        await closeDoRow(d1, row, s.status, pgDeleted, report);
        report.corrected.push({
          id: s.id,
          why: `do store closed to match Postgres (${pgDeleted ? 'deleted' : s.status})`,
        });
      }
      // Domains of a do store live in D1 only (Postgres is stale by design): never compared, never read from Postgres (NZ-D21).
      continue;
    }
    if (!row) {
      await sync(s.id);
      report.corrected.push({ id: s.id, why: 'missing from D1' });
      continue;
    }
    const same =
      row.slug === s.slug &&
      row.status === s.status &&
      row.plan === s.plan &&
      !!row.has_domain === s.hasDomain &&
      !!row.has_pending_domain === s.hasPendingDomain &&
      !!row.deleted === pgDeleted;
    const domainDrift = await domainsDiffer(s.id, row, s.hasDomain || s.hasPendingDomain);
    if (same && !domainDrift) continue;
    const d1R = restrictiveness(row.status, !!row.deleted);
    const pgR = restrictiveness(s.status, pgDeleted);
    if (d1R > pgR) {
      report.keptRestrictive.push({
        id: s.id,
        why: `D1 ${row.deleted ? 'deleted' : row.status} is stricter than Postgres ${pgDeleted ? 'deleted' : s.status}`,
      });
      continue;
    }
    await sync(s.id);
    await purgeRepaired(row, report);
    report.corrected.push({
      id: s.id,
      why: `differed (status ${row.status} -> ${s.status}, deleted ${!!row.deleted} -> ${pgDeleted}${domainDrift ? ', domain values' : ''})`,
    });
  }
  for (const [id, row] of d1ById) {
    if (pgIds.has(id)) continue;
    if (row.backend === 'do') {
      report.alertOnly.push({
        id,
        why: 'do store unknown to Postgres (never deleted by the reconciler)',
      });
      continue;
    }
    await tombstoneStoreDirectoryRow(d1, id); // never DELETE: Ebda's billing rows cascade from the stores row
    await purgeRepaired(row, report);
    report.corrected.push({ id, why: 'in D1, gone from Postgres' });
  }

  // Postgres is stale by design for a `do` store, so the mirror columns are checked against the DO, never against Postgres.
  await reconcileDoSide(
    d1,
    [...d1ById.values()].filter(r => r.backend === 'do'),
    report,
    deps.doRecord ?? readDoRecord,
    deps.repairMirror ?? repairDoMirror,
    true
  );
  await finish(report, alert);
  return report;
}

async function finish(
  report: ReconcileReport,
  alert: (title: string, body: string) => Promise<unknown> | unknown
): Promise<void> {
  if (report.corrected.length || report.keptRestrictive.length || report.alertOnly.length) {
    logger.error(
      {
        corrected: report.corrected,
        keptRestrictive: report.keptRestrictive,
        alertOnly: report.alertOnly,
      },
      '[store-directory] D1 directory drift'
    );
    // an alert that cannot be sent is logged, never thrown: the tick must not fail on its own reporting
    await Promise.resolve(
      alert(
        report.postgresSkipped
          ? 'Store directory drift between D1 and the StoreDOs'
          : 'Store directory drift between Postgres and D1',
        `corrected ${report.corrected.length}, kept-restrictive ${report.keptRestrictive.length}, alert-only ${report.alertOnly.length}: ` +
          JSON.stringify(
            [...report.corrected, ...report.keptRestrictive, ...report.alertOnly].slice(0, 20)
          )
      )
    ).catch(err => logger.error({ err }, '[store-directory] drift alert could not be sent'));
  }
}
