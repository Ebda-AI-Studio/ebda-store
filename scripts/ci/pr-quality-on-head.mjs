#!/usr/bin/env node
/**
 * Ruling PR-TARGET-1: part of the `Merge queue gate` check on a merge group. The queued PR's head must carry a PR quality run that really ran
 * and passed. From 2026-12-02 to 2026-12-08 the workflow ended as `startup_failure` (no jobs, so no check on the PR) and 39 PRs merged without
 * it: an absent check is not a red check, so something that always runs has to ask for it.
 *
 * Reads GitHub's run list for the head (workflow file + event are set by GitHub), takes the NEWEST run and requires every job by name.
 * Input: HEAD_REF = github.event.merge_group.head_ref, GITHUB_TOKEN, GITHUB_REPOSITORY. Exit 0 = pass, 1 = fail (also on any read error).
 */
export const JOBS = ['PR body sections', 'Slop baselines', 'Capability baselines'];
const REOPEN = 'edit the PR description (or close and reopen the PR) to start it, then queue again';

/** gh-readonly-queue/<base>/pr-<number>-<sha> -> number, else null */
export function queuedPr(headRef) {
  const m = /^(?:refs\/heads\/)?gh-readonly-queue\/.+\/pr-(\d+)-[0-9a-f]{40}$/.exec(headRef ?? '');
  return m ? Number(m[1]) : null;
}

/** runs: workflow runs of pr-quality.yml for this head; jobs: the newest run's jobs. Returns { ok, wait, message }. */
export function judge(runs, jobs) {
  const run = newest(runs);
  if (!run)
    return { ok: false, wait: false, message: `PR quality never ran on this head: ${REOPEN}` };
  if (run.status !== 'completed')
    return { ok: false, wait: true, message: `PR quality is ${run.status}` };
  if (run.conclusion !== 'success')
    return { ok: false, wait: false, message: `PR quality ended as ${run.conclusion}` };
  // a green run with a missing or skipped job is not a green check
  const bad = JOBS.filter(n => !(jobs ?? []).some(j => j.name === n && j.conclusion === 'success'));
  if (bad.length)
    return { ok: false, wait: false, message: `PR quality has no success for: ${bad.join(', ')}` };
  return { ok: true, wait: false, message: `PR quality passed on this head (run ${run.id})` };
}

export const BODY_STATUS = 'PR body sections (status)';

/**
 * A body without its sections leaves the `PR body sections` job green and this status pending (RETRO-1222), so the job alone no longer says
 * the description is complete. `statuses`: the latest status per context on the head; `run`: the run `judge()` accepted. A status belongs to
 * the commit, not the PR (another branch can sit on the same commit), so it counts only when this run posted it. Returns a refusal, or null.
 * No status at all passes: that run (a fork, or an older workflow) still fails the job itself.
 */
export function judgeBody(statuses, run) {
  const s = (statuses ?? []).find(x => x.context === BODY_STATUS);
  if (!s) return null;
  const refuse = why => ({ ok: false, wait: false, message: `${BODY_STATUS} ${why}` });
  if (!s.target_url?.endsWith(`/actions/runs/${run.id}`))
    return refuse(
      'was not posted by this PR quality run: edit the PR description, then queue again'
    );
  if (s.state === 'success') return null;
  return refuse(
    `is ${s.state} (${s.description ?? 'no description'}): complete the PR description, then queue again`
  );
}

export const newest = runs =>
  (runs ?? [])
    .filter(r => r.event === 'pull_request')
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || a.id - b.id)
    .at(-1) ?? null;

async function api(path) {
  const base = process.env.GITHUB_API_URL ?? 'https://api.github.com';
  const r = await fetch(`${base}/repos/${process.env.GITHUB_REPOSITORY}${path}`, {
    signal: AbortSignal.timeout(15_000),
    headers: {
      Authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      Accept: 'application/vnd.github+json',
    },
  });
  if (!r.ok) throw new Error(`GET ${path} -> HTTP ${r.status}`);
  return r.json();
}

/**
 * The runs that belong to this PR. GitHub's run list does not name the PR that started a run (`pull_requests` lists every open PR with that head
 * and is empty for a fork), so a run counts only from the PR's own repository and branch, and never when it is listed for another PR.
 */
export const ownRuns = (runs, pull) =>
  runs.filter(
    r =>
      r.head_sha === pull.head.sha &&
      r.head_branch === pull.head.ref &&
      r.head_repository?.full_name === pull.head.repo?.full_name &&
      (r.pull_requests ?? []).every(p => p.number === pull.number)
  );

async function look(pr) {
  const pull = await api(`/pulls/${pr}`);
  const { sha, ref, user } = pull.head;
  // a second PR (open or closed) from the same branch at the same commit: its runs cannot be told apart from ours
  const head = encodeURIComponent(`${user.login}:${ref}`);
  const twin = (await api(`/pulls?state=all&head=${head}&per_page=100`)).find(
    p => p.number !== pr && p.head.sha === sha
  );
  if (twin)
    return {
      ok: false,
      wait: false,
      message: `#${twin.number} has the same branch and commit, so a run cannot be tied to this PR: close it if it is open, push a new commit, then queue again`,
    };
  const all = await api(
    `/actions/workflows/pr-quality.yml/runs?event=pull_request&head_sha=${sha}&per_page=100`
  );
  const runs = ownRuns(all.workflow_runs, pull);
  const run = newest(runs);
  const jobs =
    run?.status === 'completed'
      ? (await api(`/actions/runs/${run.id}/jobs?per_page=100`)).jobs
      : [];
  const verdict = judge(runs, jobs);
  if (!verdict.ok) return verdict;
  return judgeBody((await api(`/commits/${sha}/status?per_page=100`)).statuses, run) ?? verdict;
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const pr = queuedPr(process.env.HEAD_REF);
  let v = { ok: false, wait: false, message: `no PR number in "${process.env.HEAD_REF ?? ''}"` };
  // a description edit while queued restarts the run, and a read can fail once: ask for up to about 3 minutes
  for (let i = 0; pr && i < 9; i++) {
    if (i) await new Promise(done => setTimeout(done, Number(process.env.RETRY_MS ?? 20_000)));
    v = await look(pr).catch(e => ({
      ok: false,
      wait: true,
      message: `cannot read: ${e.message}`,
    }));
    if (!v.wait) break;
  }
  console.log(`${v.ok ? '' : '::error::'}pr-quality-on-head: ${pr ? `#${pr}: ` : ''}${v.message}`);
  process.exit(v.ok ? 0 : 1);
}
