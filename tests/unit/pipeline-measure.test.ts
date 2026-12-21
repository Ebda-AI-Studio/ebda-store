import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs script, no types
import { median, queueMinutes, jobMinutes, summarise } from '../../ops/pipeline-measure.mjs';

describe('ops/pipeline-measure.mjs (CI-SPEED-2 baseline)', () => {
  it('median of odd, even and empty lists', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
    expect(median([])).toBeNull();
  });
  it('queue time runs from the LAST queue entry before the merge (an ejected PR counts its final attempt)', () => {
    const t = [
      { event: 'added_to_merge_queue', created_at: '2026-12-21T10:00:00Z' },
      { event: 'removed_from_merge_queue', created_at: '2026-12-21T10:20:00Z' },
      { event: 'added_to_merge_queue', created_at: '2026-12-21T11:00:00Z' },
      { event: 'commented', created_at: '2026-12-21T11:05:00Z' },
    ];
    expect(queueMinutes('2026-12-21T11:30:00Z', t)).toBe(30);
  });
  it('a PR that never entered the queue has no queue time', () => {
    expect(
      queueMinutes('2026-12-21T11:30:00Z', [
        { event: 'labeled', created_at: '2026-12-21T11:00:00Z' },
      ])
    ).toBeNull();
  });
  it('job minutes sum finished jobs only', () => {
    expect(
      jobMinutes([
        { started_at: '2026-12-21T10:00:00Z', completed_at: '2026-12-21T10:03:00Z' },
        { started_at: '2026-12-21T10:00:00Z', completed_at: '2026-12-21T10:01:30Z' },
        { started_at: '2026-12-21T10:00:00Z', completed_at: null },
        { started_at: null, completed_at: null },
      ])
    ).toBe(4.5);
  });
  it('summary: job-min per merged PR is total over merged PRs', () => {
    expect(
      summarise({ mergedPrs: 4, queueMins: [10, 30], ciRuns: 3, jobMin: [100, 200, 100] })
    ).toEqual({
      merged_prs: 4,
      queued_prs: 2,
      queue_to_merge_median_min: 20,
      ci_runs: 3,
      ci_job_min_total: 400,
      ci_job_min_per_merged_pr: 100,
    });
    expect(
      summarise({ mergedPrs: 0, queueMins: [], ciRuns: 0, jobMin: [] }).ci_job_min_per_merged_pr
    ).toBeNull();
  });
});
