/**
 * BILLING-SWEEPS-1221 (register row 3504): the mode switch and the per-day run record of the daily billing sweeps.
 * Plan: docs/plans/2026-12-21-billing-cycle-caller.md.
 *
 * Mode `BILLING_SWEEPS_MODE`: `off` (the step does nothing), `shadow` (the DEFAULT: read-only, reports what each pass would do) or
 * `live`. Only the exact value `live` ever runs the passes; an unset, empty or unrecognised value is `shadow`, never `live`.
 * The variable is a plain `vars` entry in apps/api/wrangler.jsonc, changed by a PR (live needs a separate yes from Ahmad).
 *
 * The run record is the platform D1 table `billing_cycle_runs`, keyed (day, mode): a second tick the same Cairo day in the same
 * mode does not start a second run, and a same-day shadow-then-live flip writes its own row. A row that was started but never
 * finished (the run died) lets the SAME mode run again; every pass is idempotent, so that is a resume, not a repeat.
 */
import { d1All, d1Run, onD1 } from '../platform/billing-d1';

export type SweepsMode = 'off' | 'shadow' | 'live';

/** `live` only for the exact value; `off` only for the exact value; everything else (unset, empty, garbage) is `shadow`. */
export function resolveSweepsMode(raw: string | undefined | null): SweepsMode {
  const v = (raw ?? '').trim().toLowerCase();
  if (v === 'live') return 'live';
  if (v === 'off') return 'off';
  return 'shadow';
}

/** The Cairo calendar day of an instant, YYYY-MM-DD. */
export function cairoDay(now: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

// pq-allow(unused-export): the return type of claimCycleRun
export type RunClaim = 'claimed' | 'resume' | 'done';

/**
 * Claim today's run in this mode. `claimed`: first run, `resume`: a row exists but was never finished (run again), `done`: already
 * finished today in this mode (do nothing). Off D1 (local Node tests on Postgres) there is no table: every run is `claimed`.
 */
export async function claimCycleRun(day: string, mode: SweepsMode, now: Date): Promise<RunClaim> {
  if (!(await onD1())) return 'claimed';
  const inserted = await d1Run(
    `INSERT OR IGNORE INTO billing_cycle_runs (day, mode, started_at) VALUES (?1, ?2, ?3)`,
    day,
    mode,
    now.getTime()
  );
  if (inserted === 1) return 'claimed';
  const rows = await d1All<{ finished_at: number | null }>(
    `SELECT finished_at FROM billing_cycle_runs WHERE day = ?1 AND mode = ?2`,
    day,
    mode
  );
  return rows[0]?.finished_at == null ? 'resume' : 'done';
}

/** Stamp the run finished with its summary (counts only). */
export async function finishCycleRun(
  day: string,
  mode: SweepsMode,
  now: Date,
  summary: unknown
): Promise<void> {
  if (!(await onD1())) return;
  await d1Run(
    `UPDATE billing_cycle_runs SET finished_at = ?3, summary_json = ?4 WHERE day = ?1 AND mode = ?2`,
    day,
    mode,
    now.getTime(),
    JSON.stringify(summary)
  );
}
