import type { JobDef } from '../../jobs/types';
import logger from '../../logger';
import { inngest } from '../client';
import { sendAlert } from '../../../services/alerts.service';
import {
  executeStoreDeletion,
  MAX_EXECUTION_RECOVERIES,
  recoverFailedExecution,
  type RecoveryResult,
} from '../../../services/store-deletion.service';
import { productionDeletionDeps } from '../../../services/store-deletion.wiring';

/**
 * Owner store deletion, after the 14-day cooling-off (SELF-SERVICE gap A11, Ruling STORE-LIFECYCLE-1).
 *
 * `store/deletion.scheduled` carries only ids: this job sleeps until `executeAfter`, then asks the SERVICE to execute, which
 * re-reads the request from the store (cancelled / replaced / not due / guard flipped all stop it) and re-checks money in flight
 * and billing before `StoreService.delete`. A blocked store is re-checked daily for up to 30 days, then a P1 alert names it
 * (the request stays pending: the owner sees the named reason in Settings). A lost event only means a deletion never runs (fails
 * safe); the request stays visible and cancellable.
 */
const MAX_BLOCKED_DAYS = 30;

/**
 * The job died for good (retries spent). `recoverFailedExecution` puts a stuck request back to `pending` (or finds the committed delete's
 * pending erasure) and queues the next attempt for tomorrow, up to MAX_EXECUTION_RECOVERIES; a P1 alert says which, because an
 * owner-requested deletion failed. Exported so a test drives the real recovery.
 */
// pq-allow(unused-export): test seam, imported by tests/unit/store-deletion-job-failure.test.ts
export async function handleStoreDeletionFailure(
  data: { storeId?: string; requestId?: string; recovery?: number },
  reason: string
): Promise<RecoveryResult> {
  const { storeId, requestId } = data;
  const none: RecoveryResult = { recovered: false, retryScheduled: false, exhausted: false };
  if (!storeId || !requestId) return none;
  let r = none;
  try {
    r = await recoverFailedExecution(
      { storeId, requestId, reason, recovery: data.recovery },
      productionDeletionDeps()
    );
  } catch (e) {
    reason = `${reason}; recovery failed: ${e instanceof Error ? e.message : String(e)}`;
  }
  // Nothing stuck (the owner cancelled, the deletion finished, or another run already recovered it) is not a page: an info alert keeps the
  // trail. A recovery that threw or found a state it cannot explain, a retry that could not be queued and spent retries are P1.
  const benign = r.settled === true;
  const outcome = r.exhausted
    ? `NEEDS MANUAL ACTION: the ${MAX_EXECUTION_RECOVERIES} automatic retries are spent.`
    : r.retryScheduled
      ? `Retry queued for tomorrow (attempt ${r.attempt}/${MAX_EXECUTION_RECOVERIES}).`
      : r.recovered
        ? 'The retry could NOT be queued: NEEDS MANUAL ACTION.'
        : benign
          ? 'Nothing to recover: the request was cancelled, finished, replaced or already recovered.'
          : 'Request NOT recovered: check settings.deletionRequest and the erasure marker by hand.';
  await sendAlert({
    level: benign ? 'info' : 'p1',
    scope: 'store',
    source: 'job.store-deletion-execute',
    title: benign
      ? 'Owner store deletion run failed, nothing stuck'
      : 'Owner store deletion FAILED',
    body: `Store ${storeId}, request ${requestId}: ${reason}. ${outcome}`,
  } as Parameters<typeof sendAlert>[0]).catch(() => undefined);
  return r;
}

export const storeDeletionExecute: JobDef = inngest.createFunction(
  {
    id: 'store-deletion-execute',
    name: 'Owner store deletion after the cooling-off',
    retries: 3,
    triggers: [{ event: 'store/deletion.scheduled' }],
    onFailure: async ({ event, error }) => {
      const data = (event?.data?.event?.data ?? {}) as {
        storeId?: string;
        requestId?: string;
        recovery?: number;
      };
      await handleStoreDeletionFailure(data, error?.message ?? 'job failed');
    },
  },
  async ({ event, step }) => {
    const { storeId, requestId, executeAfter } = event.data as {
      storeId?: string;
      requestId?: string;
      executeAfter?: string;
    };
    if (!storeId || !requestId || !executeAfter) {
      logger.warn({ event: event.name }, 'store/deletion.scheduled without ids - skipping');
      return { outcome: 'bad-event' };
    }
    await step.sleepUntil('cooling-off', executeAfter);
    for (let day = 0; day <= MAX_BLOCKED_DAYS; day++) {
      const result = await step.run(`execute-${day}`, () =>
        executeStoreDeletion({ storeId, requestId }, productionDeletionDeps())
      );
      if (result.outcome !== 'blocked') return result;
      // LEGAL-STOP-1223: a held request ends the job at once. Its days do not count as blocked, and nothing starts it again by
      // itself when the hold is lifted: Ahmad decides that. No sweep picks it up.
      if (result.reasons.some(r => r.code === 'STORE_DELETION_ON_HOLD')) {
        await step.run('alert-held', () =>
          sendAlert({
            level: 'info',
            scope: 'store',
            source: 'job.store-deletion-execute',
            title: 'Owner store deletion is held',
            body: `Store ${storeId}, request ${requestId}: not run, shop deletion is on hold. It does not run again by itself.`,
          } as Parameters<typeof sendAlert>[0])
        );
        return { outcome: 'held' };
      }
      await step.sleep(`blocked-wait-${day}`, '1d');
    }
    await step.run('alert-still-blocked', () =>
      sendAlert({
        level: 'p1',
        scope: 'store',
        source: 'job.store-deletion-execute',
        title: `Owner store deletion blocked for ${MAX_BLOCKED_DAYS} days`,
        body: `Store ${storeId}, request ${requestId}: money in flight or billing still blocks the deletion the owner asked for.`,
      } as Parameters<typeof sendAlert>[0])
    );
    return { outcome: 'blocked-too-long' };
  }
);
