/**
 * «Turn on the automatic rate» for a store on a manual rate that is about to be blocked (register row 751, GOLD-WARN-1).
 * Switching the setting alone does not help: the 6-hourly feed cron can land after the deadline. So this also runs ONE feed fetch for
 * THAT store, through the existing feed code path (`handleGoldRateFeedFetch` scoped to the store, exactly what the store's own alarm
 * runs), and reports what happened so the admin never claims a rate that is not there.
 *
 * Idempotent and bounded: a rate applied inside the last `FETCH_COOLDOWN_MINUTES` is reported as is (no second fetch), and the route
 * sits behind the settings write limiter.
 */
import type { GoldFeedAdapter } from './feed/adapter';
import { handleGoldRateFeedFetch } from '../../lib/inngest/functions/gold-rate-feed-fetch';
import { GoldRateService } from './gold-rate.service';
import { AppError } from '../../middleware/error-handler';

const FETCH_COOLDOWN_MINUTES = 5;

type AutomaticOutcome = 'applied' | 'pending' | 'failed';

interface AutomaticResult {
  feedEnabled: true;
  refresh: { outcome: AutomaticOutcome; appliedAt: string | null };
}

const newest = (rates: ReadonlyArray<{ appliedAt: string | null }>): string | null =>
  rates.reduce<string | null>(
    (a, r) => (r.appliedAt && (!a || r.appliedAt > a) ? r.appliedAt : a),
    null
  );

export async function enableAutomaticRate(
  storeId: string,
  actor: { userId: string },
  adapter?: GoldFeedAdapter,
  now: Date = new Date()
): Promise<AutomaticResult> {
  const before = await GoldRateService.getState(storeId);
  if (!before.settings.enabled)
    throw new AppError(409, 'GOLD_NOT_ENABLED', 'Gold pricing is not turned on for this store');
  if (!before.settings.feedEnabled)
    await GoldRateService.updateSettings(storeId, { ...before.settings, feedEnabled: true }, actor);

  const last = newest(before.rates);
  if (last && now.getTime() - new Date(last).getTime() < FETCH_COOLDOWN_MINUTES * 60_000)
    return { feedEnabled: true, refresh: { outcome: 'applied', appliedAt: last } };

  let res: Awaited<ReturnType<typeof handleGoldRateFeedFetch>> | null = null;
  try {
    res = await handleGoldRateFeedFetch(
      {
        step: { run: <T>(_id: string, fn: () => Promise<T>) => fn() },
        event: { data: { alarm: true, storeId } },
      },
      adapter
    );
  } catch {
    res = null;
  }
  const r = res as { stores?: number; applied?: number; pending?: number; failed?: number } | null;
  const after = await GoldRateService.getState(storeId);
  const appliedAt = newest(after.rates);
  let outcome: AutomaticOutcome = 'failed';
  if (r && (r.stores ?? 0) > 0 && !(r.failed ?? 0)) {
    if ((r.applied ?? 0) > 0) outcome = 'applied';
    else if ((r.pending ?? 0) > 0) outcome = 'pending';
  }
  return { feedEnabled: true, refresh: { outcome, appliedAt } };
}
