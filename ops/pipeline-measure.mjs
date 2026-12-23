#!/usr/bin/env node
// CI-SPEED-2 (D05-002 / D06-005): the 1-week comparison baseline. Prints, for the last N hours (default 48), the median add-to-queue -> merged time
// and the CI job-minutes per merged PR, by the method of ~/.claude/handoff/df18deab-pipeline-measure.md (gh api only, read-only, no secret):
//   - merged PRs: `gh pr list --state merged`; queue time = `merged_at` minus the LAST `added_to_merge_queue` timeline event before it
//   - CI cost: every run of the CI workflow (ci.yml) created in the window, event pull_request or merge_group; job-min = sum of (completed - started) of its jobs
//   - job-min per merged PR = total CI job-min / merged PRs (it includes re-pushes, ejections and unmerged PRs, as in the baseline: ~740 on 2026-12-21)
// usage: node ops/pipeline-measure.mjs [hours=48] [owner/repo=Ebda-AI-Studio/ebda-store]
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const median = xs => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** minutes between the last queue entry before `mergedAt` and `mergedAt`; null when the PR never entered the queue (merged directly) */
export function queueMinutes(mergedAt, timeline) {
  const merged = Date.parse(mergedAt);
  const adds = timeline
    .filter(e => e.event === 'added_to_merge_queue' && Date.parse(e.created_at) <= merged)
    .map(e => Date.parse(e.created_at));
  if (adds.length === 0) return null;
  return (merged - Math.max(...adds)) / 60000;
}

/** job-minutes of finished jobs; a job that never started or finished counts 0 */
export function jobMinutes(jobs) {
  let ms = 0;
  for (const j of jobs) {
    const a = Date.parse(j.started_at);
    const b = Date.parse(j.completed_at);
    if (Number.isFinite(a) && Number.isFinite(b) && b > a) ms += b - a;
  }
  return ms / 60000;
}

export function summarise({ mergedPrs, queueMins, ciRuns, jobMin }) {
  const total = jobMin.reduce((a, b) => a + b, 0);
  const round = x => (x === null ? null : Math.round(x * 10) / 10);
  return {
    merged_prs: mergedPrs,
    queued_prs: queueMins.length,
    queue_to_merge_median_min: round(median(queueMins)),
    ci_runs: ciRuns,
    ci_job_min_total: Math.round(total),
    ci_job_min_per_merged_pr: mergedPrs > 0 ? Math.round(total / mergedPrs) : null,
  };
}

const gh = (...args) =>
  execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
const ghJson = (...args) => JSON.parse(gh(...args));
// `--paginate --slurp` gives an array of pages
const ghPages = (path, pick) => ghJson('api', '--paginate', '--slurp', path).flatMap(pick);

function main() {
  const hours = Number(process.argv[2] ?? 48);
  const repo = process.argv[3] ?? 'Ebda-AI-Studio/ebda-store';
  if (!Number.isFinite(hours) || hours <= 0) throw new Error('hours must be a positive number');
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('repo must be owner/name');
  const since = new Date(Date.now() - hours * 3600e3).toISOString().slice(0, 19) + 'Z';

  const prs = ghJson(
    'pr',
    'list',
    '-R',
    repo,
    '--state',
    'merged',
    '--search',
    `merged:>=${since}`,
    '--limit',
    '500',
    '--json',
    'number,mergedAt'
  );
  const queueMins = [];
  for (const pr of prs) {
    const timeline = ghPages(`repos/${repo}/issues/${pr.number}/timeline?per_page=100`, p => p);
    const q = queueMinutes(pr.mergedAt, timeline);
    if (q !== null) queueMins.push(q);
  }

  const runs = ghPages(
    `repos/${repo}/actions/workflows/ci.yml/runs?created=%3E%3D${since}&per_page=100`,
    p => p.workflow_runs
  ).filter(r => r.event === 'pull_request' || r.event === 'merge_group');
  const jobMin = runs.map(r =>
    jobMinutes(ghPages(`repos/${repo}/actions/runs/${r.id}/jobs?per_page=100`, p => p.jobs))
  );

  const out = {
    repo,
    window_hours: hours,
    since,
    ...summarise({ mergedPrs: prs.length, queueMins, ciRuns: runs.length, jobMin }),
  };
  console.log(JSON.stringify(out, null, 2));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
