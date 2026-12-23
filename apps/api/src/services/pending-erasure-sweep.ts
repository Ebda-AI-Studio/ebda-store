import { sendAlert } from './alerts.service';
import logger from '../lib/logger';

/** Sweep tries after which a stuck closure pages a human (one P1 per user per try beyond this, throttled by title). */
// pq-allow(unused-export): test seam, imported by apps/api/src/services/__tests__/pending-erasure-sweep.test.ts
export const PENDING_ERASURE_ALERT_AFTER = 3;
/** The page `list` asks for (data-retention.ts). */
const PAGE_SIZE = 100;

interface PendingErasureDeps {
  storeIds: () => Promise<string[]>;
  list: (storeId: string) => Promise<Array<{ userId: string; tries: number; status: string }>>;
  /** Lock the sign-in record (inactive + sessions revoked). Throws on failure. */
  lock: (storeId: string, userId: string) => Promise<unknown>;
  /**
   * Re-run the full shopper erasure (idempotent: saved ledger scope, idempotent steps) with the open-order/return refusal ON, so an
   * account that ordered again after the half-finished closure is refused (409 ACCOUNT_HAS_OPEN_*), never erased. Throws on failure.
   */
  erase: (storeId: string, userId: string) => Promise<unknown>;
  note: (storeId: string, userId: string, ok: boolean) => Promise<{ tries: number }>;
  alert?: typeof sendAlert;
  /** Reporting only: how many closures of this store are due now. Selects and erases nothing. */
  count?: (storeId: string) => Promise<number>;
}

/**
 * Finish shopper closures that stopped after the store half (PDPL: the sign-in record must not outlive the request). Per user:
 * lock the account if it is still active, then retry with the open-order refusal on; success clears the retry row; failure counts a try (the DO doubles the wait, 1h..24h) and, from the
 * `PENDING_ERASURE_ALERT_AFTER`th failure on, raises a P1 naming the store id and user id only. One failing user or store never
 * stops the rest.
 */
export async function sweepPendingErasures(deps: PendingErasureDeps) {
  const alert = deps.alert ?? sendAlert;
  const out = { found: 0, erased: 0, failed: 0, alerted: 0 };
  for (const storeId of await deps.storeIds()) {
    let rows: Array<{ userId: string; tries: number; status: string }>;
    try {
      rows = await deps.list(storeId);
    } catch (err) {
      logger.error({ err, storeId }, '[pending-erasure] listing failed');
      continue;
    }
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
    for (const { userId, status } of rows) {
      out.found += 1;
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
        const { tries } = await deps.note(storeId, userId, false).catch(() => ({ tries: 0 }));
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
    // a full page may have left others behind: report them, the next run takes them
    if (deps.count && rows.length >= PAGE_SIZE) {
      const waiting = await deps.count(storeId).catch(() => 0);
      if (waiting > 0)
        logger.warn({ storeId, waiting }, '[pending-erasure] closures past this run still wait');
    }
  }
  return out;
}
