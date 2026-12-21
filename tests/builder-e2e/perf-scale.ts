/**
 * Register row 3360: the keystroke budgets were absolute, so the same code measured 122 to 454 ms on different runners. The budget now
 * scales with how fast THIS machine is, measured in the SAME job by a fixed piece of work in the page: a runner twice as slow as the
 * reference gets twice the room, a fast one gets the plain budget (never less). The scale is capped, so a real regression of many times
 * the budget still fails, and the 300 ms stall self-check is judged against the plain budget.
 */
export const REFERENCE_MS = 15; // the fixed work below on a recent laptop core (conservative: a faster reference only tightens nothing, see the floor of 1)
export const MAX_SCALE = 3;

/** budget multiplier for a machine that ran the reference work in `measuredMs` (1 = reference speed or faster). */
export function machineScale(measuredMs: number): number {
  if (!Number.isFinite(measuredMs) || measuredMs <= 0) return 1;
  return Math.min(MAX_SCALE, Math.max(1, measuredMs / REFERENCE_MS));
}

/** The fixed work, as source for `page.evaluate` (no closure): the best of 5 runs, in ms. */
export const REFERENCE_WORK = `(() => {
  let best = Infinity;
  for (let r = 0; r < 5; r++) {
    const t = performance.now();
    let x = 0;
    for (let i = 1; i < 5000000; i++) x += Math.sqrt(i) % 7;
    if (x < 0) console.log(x); // keep the loop alive
    best = Math.min(best, performance.now() - t);
  }
  return best;
})()`;
