/**
 * Hit-ratio counters for the storefront HTML edge cache (COST-LIMITS-1216): one Analytics Engine point per sampled request,
 * so the share of HIT / STALE / MISS / BYPASS (and why a request bypassed) is a query, not a guess. No host, no path, no
 * visitor data: the outcome and the bypass reason only. Sampled 1 in {@link EDGE_STATS_ONE_IN}; each point carries its weight.
 */
export interface EdgeStatsDataset {
  writeDataPoint(point: { indexes?: string[]; blobs?: string[]; doubles?: number[] }): void;
}

export const EDGE_STATS_ONE_IN = 10;

/** A `count(state, reason)` for `serveStoreEdge`, or undefined while the dataset is not bound (the deploy adds it). */
export function edgeStatsCounter(
  dataset: EdgeStatsDataset | undefined,
  rand: () => number = Math.random
): ((state: string, reason: string) => void) | undefined {
  if (!dataset) return undefined;
  return (state, reason) => {
    if (rand() >= 1 / EDGE_STATS_ONE_IN) return;
    dataset.writeDataPoint({
      indexes: [state],
      blobs: [state, reason],
      doubles: [EDGE_STATS_ONE_IN],
    });
  };
}
