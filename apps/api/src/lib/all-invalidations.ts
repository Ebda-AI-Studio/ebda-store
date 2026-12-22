/**
 * Run independent invalidations TOGETHER (Ruling PERF-LAT-2). Each one keeps its own order inside (generation bump FIRST,
 * then the delete), and the keys and prefixes are disjoint, so nothing depends on another finishing. Run one after another
 * they cost a serial round trip each (the order path made ~18 of its 38 that way, PERF-LAT-1). Every invalidation runs to
 * its end even when another fails (a serial chain stopped at the first throw and left the rest stale), and the first
 * failure is re-thrown afterwards, so the caller logs or alerts exactly as before.
 *
 * A module of its own so that a test which stands in for `public-cache` does not have to supply it.
 */
export async function allInvalidations(tasks: Array<Promise<void>>): Promise<void> {
  const settled = await Promise.allSettled(tasks);
  const failed = settled.find((r): r is PromiseRejectedResult => r.status === 'rejected');
  if (failed) throw failed.reason;
}
