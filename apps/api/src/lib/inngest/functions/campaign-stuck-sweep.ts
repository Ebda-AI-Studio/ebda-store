import logger from '../../logger';
import { acrossStoresDb } from '../../jobs/store-db';
import type { StoreReads } from '../../repo-factory';
import { stepRunUnlessEmpty } from '../empty-exit';
import { inCampaignStore } from '../../../services/campaign.service';
import { sendAlert } from '../../../services/alerts.service';
import { campaignEndIfDone, computeRecipientCounts } from './campaign-send';

/**
 * Stuck email campaigns. Runs on the hourly order-status-fanout sweep's tick, not a cron of its own (same reason as
 * refund-claim-stuck-sweep.ts).
 *
 * `campaign-send` closes its campaign itself, also when a step fails for good (`onFailure`). A run the platform loses does
 * neither: the campaign stays `sending`, its `queued` recipients stay reserved against the store's daily limit, and the
 * next campaign is refused with a limit the merchant never used. A run lost before its first step leaves `scheduled` the
 * same way.
 *
 * The sweep puts such a campaign back to `draft` with SEND_STALLED, the state a paused campaign already uses: nothing is
 * mailed here, the reservation ends, and the merchant's Send continues with the recipients who are still `queued`. Nobody is
 * mailed twice: sent rows are skipped, a row whose mail may have gone out is closed (SEND_STARTED in campaign-send.ts), and
 * a run that wakes up late no longer owns the campaign (`scheduledAt` is its request's id, and it is gone).
 *
 * When nobody is left to mail there is nothing to continue, and Send is refused: the sweep closes the campaign instead. The
 * same for a campaign that was stopped earlier, after at least one mail, and whose last people have left the list since.
 *
 * Stuck = no sign of life for CAMPAIGN_STUCK_MINUTES. Every send batch moves the campaign's `updatedAt`; a batch lasts about
 * a minute, so two hours is far beyond a slow run and its retries.
 *
 * A shop sends one campaign at a time, so a `scheduled` one can wait for hours behind another and shows no life meanwhile. It is
 * left alone while another campaign of the shop is sending, and for the same two hours after that one ended (its turn comes
 * within minutes).
 */
const CAMPAIGN_STUCK_MINUTES = 120;
const SWEEP_TAKE = 50;

interface SweepStep {
  run<T>(id: string, fn: () => Promise<T>): Promise<T>;
}

interface StuckCampaign {
  id: string;
  storeId: string;
  /** Already back in draft: it can only be closed, not stopped again. */
  stoppedBefore: boolean;
}

export async function handleStuckCampaignSweep(
  step: SweepStep,
  event?: { data?: unknown }
): Promise<{ stopped: number }> {
  const cutoff = new Date(Date.now() - CAMPAIGN_STUCK_MINUTES * 60_000);
  // One conditional write per campaign, on the state that was read: a run that shows life or a Send in between wins, and a sweep
  // that dies half-way leaves every campaign untouched or stopped. One that is closed and dies before its last `queued` row is
  // closed keeps that row `queued`: the campaign is `sent` or `failed`, so nobody is mailed and the counts are right.
  const stuckWhere = (storeId: string) => ({
    storeId,
    status: { in: ['scheduled' as const, 'sending' as const] },
    scheduledAt: { lt: cutoff },
    updatedAt: { lt: cutoff },
  });
  const stoppedWhere = (storeId: string) => ({
    storeId,
    status: 'draft' as const,
    lastError: { in: ['SEND_STALLED', 'STORE_NOT_OPERATIONAL'] },
    sentCount: { gt: 0 },
  });

  /** Another campaign of the shop had the sending line within the last two hours: a `scheduled` one may be waiting for it. */
  const lineWasBusy = async (db: StoreReads, storeId: string, id: string) =>
    (await db.campaign.findFirst({
      where: {
        storeId,
        id: { not: id },
        status: { in: ['sending', 'sent', 'failed', 'cancelled'] },
        updatedAt: { gte: cutoff },
      },
      select: { id: true },
    })) !== null;

  const stuck: StuckCampaign[] = await stepRunUnlessEmpty(
    step,
    'find-stuck-campaigns',
    async () => {
      const found: StuckCampaign[] = [];
      await acrossStoresDb(event, async (storeId, db) => {
        const rows = await db.campaign.findMany({
          where: stuckWhere(storeId),
          select: { id: true, status: true },
          take: SWEEP_TAKE,
        });
        for (const { id, status } of rows)
          if (status !== 'scheduled' || !(await lineWasBusy(db, storeId, id)))
            found.push({ id, storeId, stoppedBefore: false });
        const drafts = await db.campaign.findMany({
          where: stoppedWhere(storeId),
          select: { id: true },
          take: SWEEP_TAKE,
        });
        for (const { id } of drafts)
          if (await campaignEndIfDone(db, storeId, id))
            found.push({ id, storeId, stoppedBefore: true });
      });
      return found;
    }
  );
  if (stuck.length === 0) return { stopped: 0 };

  let stopped = 0;
  for (const { id, storeId, stoppedBefore } of stuck) {
    const result = await step.run(`stop-stuck-campaign-${id}`, () =>
      inCampaignStore(storeId, async (db, w) => {
        const where = { ...(stoppedBefore ? stoppedWhere(storeId) : stuckWhere(storeId)), id };
        const seen = await db.campaign.findFirst({ where, select: { updatedAt: true } });
        if (!seen) return 'left-alone';
        const end = await campaignEndIfDone(db, storeId, id);
        if (stoppedBefore && !end) return 'left-alone';
        const { sentCount, failedCount } =
          end?.campaign ?? (await computeRecipientCounts(db, storeId, id));
        const r = await w.campaign.updateMany({
          where: { ...where, updatedAt: seen.updatedAt },
          data: end
            ? { ...end.campaign, scheduledAt: null }
            : {
                status: 'draft',
                scheduledAt: null,
                lastError: 'SEND_STALLED',
                sentCount,
                failedCount,
              },
        });
        if (r.count === 0) return 'left-alone';
        // Only after the campaign was won: nobody's row is closed under a Send.
        for (const { id: rowId, data } of end?.recipients ?? [])
          await w.campaignRecipient.updateMany({
            where: { id: rowId, storeId, status: 'queued' },
            data,
          });
        return end ? 'closed' : 'stopped';
      })
    );
    if (result === 'left-alone' || stoppedBefore) continue;
    stopped += 1;
    const closed = result === 'closed';
    await step.run(`alert-stuck-campaign-${id}`, async () => {
      logger.error({ campaignId: id, storeId, closed }, '[CAMPAIGN] stuck send stopped');
      await sendAlert({
        level: 'p1',
        scope: 'store',
        store: { id: storeId, name: storeId },
        source: 'campaign.send.stalled',
        title: 'Email campaign stopped: its send run was lost',
        body:
          `Campaign ${id} showed no sign of life for ${CAMPAIGN_STUCK_MINUTES} minutes. ` +
          (closed
            ? `Nobody was left to mail, so it is closed.`
            : `It is back in draft; the merchant sees why, and Send continues with the recipients who did not get it.`),
        context: { campaignId: id },
      }).catch(() => undefined);
    });
  }
  return { stopped };
}
