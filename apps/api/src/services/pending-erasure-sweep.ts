import { sendAlert } from './alerts.service';
import logger from '../lib/logger';

/** Sweep tries after which a stuck closure pages a human (one P1 per user per try beyond this, throttled by title). */
// pq-allow(unused-export): test seam, imported by apps/api/src/services/__tests__/pending-erasure-sweep.test.ts
export const PENDING_ERASURE_ALERT_AFTER = 3;
/** Accounts read, and tried, per store and run. The rest is counted and reported, never dropped. */
export const PENDING_ERASURE_PAGE = 100;

/**
 * The sweep can only read a store whose accounts live on a Durable Object. Any other route is reported as UNFINISHED, never as an empty
 * list or a zero: a store that was never asked has not said "nothing is waiting", and a zero there would let a run that stopped at its
 * limit look finished (Ruling RETENTION-PAGES-1).
 */
export function requireDoAccountRoute(route: { kind: string }, what: string): void {
  if (route.kind !== 'do')
    throw new Error(
      `${what}: the accounts of this store are not on a Durable Object (route ${route.kind}), so the sweep cannot read them`
    );
}

interface PendingErasureDeps {
  storeIds: () => Promise<string[]>;
  list: (storeId: string) => Promise<Array<{ userId: string; tries: number; status: string }>>;
  /** How many closures of this store are due now (a number only). */
  count: (storeId: string) => Promise<number>;
  /** Lock the sign-in record (inactive + sessions revoked). Throws on failure. */
  lock: (storeId: string, userId: string) => Promise<unknown>;
  /**
   * Re-run the full shopper erasure (idempotent: saved ledger scope, idempotent steps) with the open-order/return refusal ON, so an
   * account that ordered again after the half-finished closure is refused (409 ACCOUNT_HAS_OPEN_*), never erased. Throws on failure.
   */
  erase: (storeId: string, userId: string) => Promise<unknown>;
  note: (storeId: string, userId: string, ok: boolean) => Promise<{ tries: number }>;
  alert?: typeof sendAlert;
}

/**
 * Finish shopper closures that stopped after the store half (PDPL: the sign-in record must not outlive the request). Per user:
 * lock the account if it is still active, then retry with the open-order refusal on; success clears the retry row; failure counts a try (the DO doubles the wait, 1h..24h) and, from the
 * `PENDING_ERASURE_ALERT_AFTER`th failure on, raises a P1 naming the store id and user id only. One failing user or store never
 * stops the rest.
 */
export async function sweepPendingErasures(deps: PendingErasureDeps) {
  const alert = deps.alert ?? sendAlert;
  /**
   * `unfinishedStores`: present only when a store could not be read or counted, or not to the end of its list.
   * `waiting`: present only when closures past the limit of this run are still due.
   */
  const out: {
    found: number;
    erased: number;
    failed: number;
    alerted: number;
    unfinishedStores?: number;
    waiting?: number;
  } = { found: 0, erased: 0, failed: 0, alerted: 0 };
  const unfinished = () => void (out.unfinishedStores = (out.unfinishedStores ?? 0) + 1);
  // One store's list: one page a run. An account that was tried is erased or waits for its next try, so it leaves the list;
  // what is left past the page is counted, never dropped.
  async function* pendingOf(storeId: string) {
    let rows: Array<{ userId: string; tries: number; status: string }>;
    try {
      rows = await deps.list(storeId);
    } catch (err) {
      logger.error({ err, storeId }, '[pending-erasure] listing failed');
      return unfinished();
    }
    for (const row of rows) yield row;
    if (rows.length < PENDING_ERASURE_PAGE) return;
    // The page was tried by now: an erased account is gone and a failed one waits for its next try, so what is due is the rest.
    try {
      const due = await deps.count(storeId);
      if (due > 0) out.waiting = (out.waiting ?? 0) + due;
    } catch (err) {
      logger.error({ err, storeId }, '[pending-erasure] waiting closures could not be counted');
      unfinished();
    }
  }
  for (const storeId of await deps.storeIds()) {
    const page = (storeId: string, userId: string, title: string, body: string, tries: number) => {
      out.alerted += 1;
      void alert({
        level: 'p1',
        source: 'cron.pending-erasure-sweep',
        scope: 'store',
        store: { id: storeId, name: storeId },
        title: `${title} (${userId})`,
        body,
        context: { storeId, userId, tries },
      }).catch(() => undefined);
    };
    for await (const { userId, status, tries: listedTries } of pendingOf(storeId)) {
      out.found += 1;
      // The tries the listing carried. Kept as they are when the bookkeeping write fails: a failed write must not reset the count
      // (that would move the account back to the front of the next run, ahead of the accounts that never failed) nor lose its alert.
      let tries = listedTries;
      let erased = false;
      try {
        // A live account is never erased: lock first (also covers a lock that failed at closure time).
        if (status === 'active') await deps.lock(storeId, userId);
        await deps.erase(storeId, userId);
        erased = true;
      } catch (err) {
        out.failed += 1;
        const code = (err as { code?: unknown } | null)?.code;
        const refused = typeof code === 'string' && code.startsWith('ACCOUNT_HAS_OPEN_');
        logger.error({ err, storeId, userId, refused }, '[pending-erasure] retry failed');
        // If the bookkeeping write fails, leave the account where it was: the count it was listed with stands, and the sweep goes on.
        try {
          ({ tries } = await deps.note(storeId, userId, false));
        } catch (noteErr) {
          logger.warn(
            { err: noteErr, storeId, userId, tries },
            '[pending-erasure] the failed try could not be written down; the account keeps the tries it was listed with'
          );
        }
        if (refused) {
          // new open order/return since the closure began: a human decides, never the sweep
          page(
            storeId,
            userId,
            'Shopper closure refused: account ordered again after the store erase',
            'The account has an open order or return created after the closure began. It is locked and was NOT erased. Settle the order, then finish it from the merchant erase route.',
            tries
          );
        } else if (tries >= PENDING_ERASURE_ALERT_AFTER) {
          page(
            storeId,
            userId,
            'Shopper account closure is stuck',
            `A shopper closure has failed ${tries} sweeps. The sign-in record is still present. Finish it from the merchant erase route.`,
            tries
          );
        }
      }
      if (!erased) continue;
      out.erased += 1;
      // the account IS erased: a failure to clear the retry row is bookkeeping (the erased row drops out of the list), not a failed erase
      await deps
        .note(storeId, userId, true)
        .catch(err =>
          logger.warn(
            { err, storeId, userId },
            '[pending-erasure] erased, but clearing the retry row failed'
          )
        );
    }
  }
  if (out.waiting) {
    logger.warn({ ...out }, '[pending-erasure] daily limit reached, the rest was counted');
    await alert({
      level: 'info',
      source: 'cron.pending-erasure-sweep',
      scope: 'platform',
      title: 'Daily sweep of half-finished shopper closures stopped at its limit',
      body: `${out.erased} closure(s) finished, ${out.waiting} still wait for the next daily run.`,
      context: { waiting: out.waiting },
    }).catch(() => undefined);
  }
  return out;
}
