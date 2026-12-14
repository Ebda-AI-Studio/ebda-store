import type { SetupGuideState } from '@ebda/shared';

/**
 * What the top-bar setup chip shows, derived from the SAME setup-guide state the dashboard card renders (no second
 * calculation): the REQUIRED steps only (the optional domain row never counts), then it is gone. The "first 5 paid
 * orders" goal is not global chrome (brief B3.1, X3).
 */
type LaunchProgress = { phase: 'steps'; done: number; total: number } | { phase: 'done' };

export function launchProgress(g: SetupGuideState): LaunchProgress {
  if (g.requiredDone < g.requiredTotal) {
    return { phase: 'steps', done: g.requiredDone, total: g.requiredTotal };
  }
  return { phase: 'done' };
}
