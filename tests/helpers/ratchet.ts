/**
 * Ruling RATCHET-ADDONLY-1: a ratchet guard fails a PR only on GROWTH (a new violation, a count above its baseline).
 * A STALE entry (a baseline/allowlist slot whose violation no longer exists) is not a failure on a PR or in the merge queue,
 * because a fixed violation used to force every fixing PR to edit one shared file and re-break its neighbours (the rebase race).
 * Stale entries are removed by the nightly `baseline-shrink` workflow, which runs with RATCHET_STRICT_STALE=1.
 */
import { expect } from 'vitest';

/** True only in the nightly shrink job (or a local `RATCHET_STRICT_STALE=1 npx vitest ...` clean-up run). */
export const staleIsFailure = (): boolean => process.env.RATCHET_STRICT_STALE === '1';

/**
 * Assert a stale list is empty ONLY under RATCHET_STRICT_STALE=1; otherwise print it as a notice.
 * Never use this for a growth assertion.
 */
export function expectNoStale(stale: readonly string[], hint: string): void {
  if (staleIsFailure()) {
    expect(stale, hint).toEqual([]);
  } else if (stale.length > 0) {
    console.warn(
      `::notice::stale ratchet entries (removed nightly by baseline-shrink): ${stale.join(', ')}`
    );
  }
}
