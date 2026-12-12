/**
 * The manual-rate expiry warning (Ruling B5-16). Pure: the API computes it once (GET /gold-rates) and the admin only renders it,
 * so the banner and the 4 h e-mail can never disagree about who is "about to be blocked".
 *
 * Manual rate (gold pricing on, automatic rate off): nothing refreshes it, so it ages into the max-age checkout block. Automatic rate
 * on: the feed refreshes it every 6 h, so a warning there means the feed stopped; the block is the same. The warning shows from `GOLD_WARN_BEFORE_MINUTES` before that limit until the block starts (from
 * then on the existing "out of date" banner takes over).
 */
import { GOLD_WARN_BEFORE_MINUTES } from '@ebda/shared';

// pq-allow(unused-export): named by GoldRateService.getState declared return type (TS4050)
export interface ExpiryWarning {
  /** Gold pricing on and the automatic rate off: nothing renews the rate. */
  manual: boolean;
  /** The automatic rate is on: a warning then means the feed has NOT renewed the rate (it failed or is down). */
  automatic: boolean;
  /** When the OLDEST applied rate was set (ISO), for «has not updated since HH:MM»; null with no rate. */
  oldestAppliedAt: string | null;
  /** Whole minutes until the oldest rate reaches the max age; null when it cannot be told (no rate, or not manual). */
  expiresInMinutes: number | null;
  /** True inside the warning window, before the block. */
  warn: boolean;
  warnBeforeMinutes: number;
}

export function expiryWarning(
  settings: { enabled: boolean; feedEnabled: boolean; maxAgeMinutes: number },
  appliedAts: ReadonlyArray<Date | null>,
  now: Date
): ExpiryWarning {
  const manual = settings.enabled && !settings.feedEnabled;
  const automatic = settings.enabled && settings.feedEnabled;
  const dates = appliedAts.filter((d): d is Date => d !== null);
  const base = { manual, automatic, warnBeforeMinutes: GOLD_WARN_BEFORE_MINUTES };
  // The block is by the rate's AGE whatever the feed setting (assertRatesFresh), so the warning is too: a feed-on store whose feed
  // stopped is blocked at the limit exactly like a manual one.
  if (!settings.enabled || dates.length === 0)
    return { ...base, expiresInMinutes: null, oldestAppliedAt: null, warn: false };
  const oldest = dates.reduce((a, b) => (a <= b ? a : b));
  const age = Math.max(0, Math.floor((now.getTime() - oldest.getTime()) / 60_000));
  const expiresInMinutes = settings.maxAgeMinutes - age;
  return {
    ...base,
    expiresInMinutes,
    oldestAppliedAt: oldest.toISOString(),
    warn: expiresInMinutes > 0 && expiresInMinutes <= GOLD_WARN_BEFORE_MINUTES,
  };
}
