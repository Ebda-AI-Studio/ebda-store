/**
 * The manual-rate expiry warning (Ruling B5-16). Pure: the API computes it once (GET /gold-rates) and the admin only renders it,
 * so the banner and the 4 h e-mail can never disagree about who is "about to be blocked".
 *
 * A store is "on a manual rate" when gold pricing is on and the automatic rate is off: nothing refreshes its rate, so it ages into
 * the max-age checkout block. The warning shows from `GOLD_WARN_BEFORE_MINUTES` before that limit until the block starts (from
 * then on the existing "out of date" banner takes over).
 */
import { GOLD_WARN_BEFORE_MINUTES } from '@ebda/shared';

// pq-allow(unused-export): named by GoldRateService.getState declared return type (TS4050)
export interface ExpiryWarning {
  /** Gold pricing on and the automatic rate off: the one case where nothing renews the rate. */
  manual: boolean;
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
  const ages = appliedAts
    .filter((d): d is Date => d !== null)
    .map(d => Math.max(0, Math.floor((now.getTime() - d.getTime()) / 60_000)));
  if (!manual || ages.length === 0)
    return {
      manual,
      expiresInMinutes: null,
      warn: false,
      warnBeforeMinutes: GOLD_WARN_BEFORE_MINUTES,
    };
  const expiresInMinutes = settings.maxAgeMinutes - Math.max(...ages);
  return {
    manual,
    expiresInMinutes,
    warn: expiresInMinutes > 0 && expiresInMinutes <= GOLD_WARN_BEFORE_MINUTES,
    warnBeforeMinutes: GOLD_WARN_BEFORE_MINUTES,
  };
}
