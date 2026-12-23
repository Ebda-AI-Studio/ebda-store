#!/usr/bin/env node
// Ruling PR-TARGET-1: which PR does this `workflow_run` review, and what is the verdict? Runs from the default branch only.
// Nothing the pull request wrote is trusted: no artifact, no log, no run title, no conclusion of the request run. The head sha, head
// repository and head branch come from GitHub's own event; everything else is read from the GitHub API.
//   node target.mjs target    outputs mode (review | pass | fail | none), pr, reason, drop_label
//   node target.mjs verdict   turns the job results into one commit status `AI review` on the head; exit 1 unless it is a success
// Fail closed: an API error throws (the run goes red, no success status is written).
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { decide as stampOn } from './size-stamp.mjs';
import { protectedChanges } from '../../scripts/ci/deploy-change-label.mjs';
import { protectedReview } from '../../scripts/ci/protected-review.mjs';

export const PASS_LABEL = 'ai-review-passed';
export const CONTEXT = 'AI review';
export const VERDICT_JOB = 'AI review verdict';
export const REVIEW_JOB = 'AI review';
/** The verdicts of one run's jobs. A review that a newer push cancelled (#1713) still ends in a failed verdict job: it judged nothing. */
export const verdictJobs = jobs =>
  jobs.some(j => j.name === REVIEW_JOB && j.conclusion === 'cancelled') ? [] : jobs.filter(j => j.name === VERDICT_JOB);
// CI-SPEED-2 (D05-002, Ahmad CANON-NOW-1221): the bot reviews a PR once (when it is ready), then again only on the `re-review` label, or on every
// new head while a money/auth label is on the PR. Any other push carries the earlier verdict forward (no `claude` run, no classify).
export const RE_REVIEW_LABEL = 're-review';
export const ALWAYS_REVIEW_LABELS = ['needs-ahmad', 'money', 'auth'];

/**
 * The PR commit a prior review run belongs to, or null. The sha is NOT parsed out of the run title: it is the element of `shas` (GitHub's
 * own commit list of this PR) for which the title equals exactly `AI review <repo> <sha>`, and it must be 40 lowercase hex. A title that
 * says anything else (extra words, another sha, a sha of a commit outside this PR, a crafted PR title or branch name) matches nothing.
 * `r.head_sha` of the run cannot be used: a `workflow_run` run reports the default branch's sha, not the reviewed commit.
 */
export function priorHeadSha(title, repoName, shas) {
  for (const s of shas) if (/^[0-9a-f]{40}$/.test(s) && title === `AI review ${repoName} ${s}`) return s;
  return null;
}

/**
 * Does a push touch a path that needs a fresh review? `files` are GitHub compare files [{filename, status}]. Money and auth come from the ONE
 * deploy-change list (scripts/ci/deploy-change-paths.json, the gold-rate feed carved out per GOLD-FEED-NOT-MONEY-1222); migrations, workflows,
 * CI scripts and wrangler config are added. A rename counts as its old path deleted and its new path added: moving a money file away is a money
 * change. null (a failed or truncated lookup) is risky.
 */
export function riskyDelta(files) {
  if (!Array.isArray(files)) return true;
  const changes = files.flatMap(x => [
    { file: x.filename, status: x.status === 'removed' ? 'D' : x.status === 'added' || x.status === 'renamed' ? 'A' : 'M' },
    ...(x.previous_filename ? [{ file: x.previous_filename, status: 'D' }] : []),
  ]);
  if (protectedChanges(changes, () => 'DROP', () => 'delete').length > 0) return true;
  return changes.some(c =>
    /(^|\/)migrations?\/|\.sql$|^\.github\/|^scripts\/ci\/|(^|\/)wrangler[^/]*\.(jsonc|json|toml)$|^packages\/cf-migrate\//.test(c.file)
  );
}

/** The one open PR into the default branch whose head is exactly the commit (and repository) GitHub says was pushed; null if none. */
export function findPr(run, pulls, defaultBranch) {
  return (
    pulls.find(
      p =>
        p.state === 'open' &&
        p.base.ref === defaultBranch &&
        p.head.sha === run.head_sha &&
        p.head.repo?.full_name === run.head_repository?.full_name
    ) ?? null
  );
}

/** When this head first reached this branch: GitHub's earliest pull_request run for it (the request run itself is one of them). */
export function headFirstSeen(run, runs) {
  const times = runs
    .filter(
      r =>
        r.event === 'pull_request' &&
        r.head_sha === run.head_sha &&
        r.head_branch === run.head_branch &&
        r.head_repository?.full_name === run.head_repository?.full_name
    )
    .map(r => Date.parse(r.created_at));
  return Math.min(Date.parse(run.created_at), ...times);
}

/**
 * A person put `ai-review-passed` on the PR and it is still there. A bot's label (any workflow token) never counts. A label belongs to the PR, not
 * to a commit, so it is only the request: WHICH commit was approved is said by the controller stamp on that exact sha (size-stamp.mjs).
 */
export function labelledByPerson(pr, issueEvents) {
  if (!pr.labels.some(l => l.name === PASS_LABEL)) return false;
  const last = issueEvents
    .filter(e => (e.event === 'labeled' || e.event === 'unlabeled') && e.label?.name === PASS_LABEL)
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
    .at(-1);
  return last?.event === 'labeled' && last.actor?.type === 'User';
}

/**
 * statuses: the commit statuses of exactly run.head_sha. openPulls: open PRs into the default branch (read for a fork only).
 * earlier: verdict jobs of earlier runs of THIS workflow on this head, [{conclusion, completed_at}].
 * prior: verdict jobs of runs of this workflow on OTHER heads of the same PR (CI-SPEED-2), same shape.
 * priorProtected: the newest of them is on a head that had a protected review. That review is for one exact head, so it is never carried.
 * rerun: a person re-ran the request or the review, so an earlier verdict does not stand.
 */
const protectedStatusPrefix = 'Verified protected review: ';

/** Did a protected review ever decide this commit? `statuses` are the commit statuses of exactly that commit. */
export const hadProtectedReview = statuses =>
  statuses.some(s => s.context === CONTEXT && s.description?.startsWith(protectedStatusPrefix));

export function requestedHead(run, repositoryId) {
  if (run.event === 'pull_request') return run;
  if (run.event !== 'pull_request_review') return null;
  const matches = (run.pull_requests ?? []).filter(
    pr => pr.base?.repo?.id === repositoryId && pr.head?.repo?.id === run.head_repository?.id
  );
  const head = matches.length === 1 ? matches[0].head : null;
  if (!head || !/^[a-f0-9]{40}$/.test(head.sha) || !head.ref) return null;
  return { ...run, head_sha: head.sha, head_branch: head.ref };
}

export function decide({
  run,
  repo,
  pr,
  issueEvents,
  statuses,
  openPulls = [],
  earlier,
  prior = [],
  rerun,
  deltaRisky = true,
  priorProtected = false,
  evidence,
}) {
  if (!['pull_request', 'pull_request_review'].includes(run.event)) return { mode: 'none', reason: 'unrecognized review request' };
  if (!pr) return { mode: 'none', reason: 'no open pull request into the default branch has this head' };
  const fork = run.head_repository?.full_name !== repo;
  // the status belongs to the commit, so a commit that is also the head of our own PR gets its verdict from that PR alone
  const ours = openPulls.find(p => p.head.sha === run.head_sha && p.head.repo?.full_name === repo);
  if (fork && ours) return { mode: 'none', reason: `#${ours.number} of this repository has the same head and decides` };
  if (!fork && !pr.draft) {
    if (evidence?.ok) return { mode: 'protected', reason: evidence.reason };
    const wasProtected = statuses.find(status => status.context === 'AI review')
      ?.description?.startsWith(protectedStatusPrefix);
    if (wasProtected || ['changes-requested', 'allowlisted-review-dismissed-or-changes-requested'].includes(evidence?.reason))
      return { mode: 'fail', reason: 'Current independent protected review is required' };
  }
  if (run.event === 'pull_request_review') return { mode: 'none', reason: 'No matching protected review' };
  if (labelledByPerson(pr, issueEvents) && stampOn(statuses).pass)
    return { mode: 'pass', reason: 'a maintainer approved exactly this commit (controller stamp + ai-review-passed)' };
  if (fork)
    return {
      mode: 'fail',
      reason: 'fork PR: a maintainer must review this commit, stamp it (controller/review), then add ai-review-passed',
      dropLabel: true,
    };
  if (pr.draft) return { mode: 'none', reason: 'draft: reviewed when it is marked ready' };
  const last = earlier
    .filter(j => j.conclusion === 'success' || j.conclusion === 'failure')
    .sort((a, b) => Date.parse(a.completed_at) - Date.parse(b.completed_at))
    .at(-1);
  const done = j => j.conclusion === 'success' || j.conclusion === 'failure';
  const newest = [...earlier, ...prior]
    .filter(done)
    .sort((a, b) => Date.parse(a.completed_at) - Date.parse(b.completed_at))
    .at(-1);
  // `re-review` labelled after the newest verdict of this PR: review again, once per labelling (take it off and put it back to ask again)
  if (
    newest &&
    issueEvents.some(
      e => e.event === 'labeled' && e.label?.name === RE_REVIEW_LABEL && Date.parse(e.created_at) > Date.parse(newest.completed_at)
    )
  )
    return { mode: 'review', reason: 'the re-review label was set after the last verdict' };
  if (last && !rerun)
    return last.conclusion === 'success'
      ? { mode: 'pass', reason: 'this head already passed the review' }
      : { mode: 'fail', reason: 'this head already failed the review; push a fix or re-run the review' };
  // a NEW head of a PR that was reviewed before: money/auth PRs are reviewed on every head, the rest carry the earlier verdict
  // ...and so is a push that itself touches a money / auth / migration / workflow path, whatever the labels say (deltaRisky: the files
  // changed since the last reviewed head; an unknown delta counts as risky, so a missing lookup never carries a verdict)
  const sensitive = pr.labels.some(l => ALWAYS_REVIEW_LABELS.includes(l.name)) || deltaRisky || priorProtected;
  const lastPrior = prior
    .filter(done)
    .sort((a, b) => Date.parse(a.completed_at) - Date.parse(b.completed_at))
    .at(-1);
  if (lastPrior && !sensitive && !rerun)
    return lastPrior.conclusion === 'success'
      ? {
          mode: 'pass',
          reason: 'an earlier head passed the review; a push alone is not re-reviewed (label re-review, or needs-ahmad/money/auth, to review this head)',
        }
      : {
          mode: 'fail',
          reason: 'an earlier head failed the review; label re-review to review this head (or needs-ahmad/money/auth for a review of every head)',
        };
  return { mode: 'review', reason: 'review this head' };
}

/** The final state from the job results. Only the two complete, successful paths are a success. */
export function verdict({ mode, reason, classify, risky, review }) {
  if (mode === 'pass') return { state: 'success', description: reason };
  if (mode === 'protected' && classify === 'success')
    return { state: 'success', description: protectedStatusPrefix + reason };
  if (mode === 'fail') return { state: 'failure', description: reason };
  if (mode === 'review' && classify === 'success') {
    if (risky === 'false' && review === 'skipped')
      return { state: 'success', description: 'docs, markdown or new tests only: no review needed' };
    if (risky === 'true' && review === 'success')
      return { state: 'success', description: 'no critical findings on this head' };
  }
  return {
    state: 'failure',
    description: `not passed (classify ${classify || 'missing'}, review ${review || 'missing'})`,
  };
}

const env = process.env;
async function api(path, init = {}) {
  const r = await fetch(`${env.GITHUB_API_URL ?? 'https://api.github.com'}/repos/${env.GITHUB_REPOSITORY}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    },
  });
  if (!r.ok) throw new Error(`${init.method ?? 'GET'} ${path} -> HTTP ${r.status}`);
  return r.json();
}
async function pages(path, pick = x => x) {
  const out = [];
  for (let page = 1; ; page++) {
    const items = pick(await api(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`));
    out.push(...items);
    if (items.length < 100) return out;
  }
}
const setStatus = (sha, state, description) =>
  api(`/statuses/${sha}`, {
    method: 'POST',
    body: JSON.stringify({
      state,
      context: CONTEXT,
      description: description.slice(0, 140),
      target_url: `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`,
    }),
  });

async function target(event) {
  const run = requestedHead(event.workflow_run, event.repository.id);
  if (!run) {
    appendFileSync(env.GITHUB_OUTPUT, 'mode=none\n');
    return;
  }
  const head = `${run.head_repository?.owner?.login}:${run.head_branch}`;
  const pulls = await pages(`/pulls?state=open&head=${encodeURIComponent(head)}`);
  const pr = findPr(run, pulls, event.repository.default_branch);
  let issueEvents = [];
  let statuses = [];
  let openPulls = [];
  const earlier = [];
  const prior = [];
  let deltaRisky = true;
  let priorProtected = false;
  if (pr) {
    issueEvents = await pages(`/issues/${pr.number}/events`);
    statuses = await pages(`/commits/${run.head_sha}/statuses`);
    if (run.head_repository?.full_name !== env.GITHUB_REPOSITORY)
      openPulls = await pages(`/pulls?state=open&base=${encodeURIComponent(event.repository.default_branch)}`);
    const runs = await pages(`/actions/runs?event=pull_request&head_sha=${run.head_sha}`, x => x.workflow_runs);
    // every head this PR has had (CI-SPEED-2: a verdict of an earlier head is carried to a new one); runs are looked up from the PR's creation
    const shas = new Set((await pages(`/pulls/${pr.number}/commits`)).map(c => c.sha));
    const since = new Date(Math.min(headFirstSeen(run, runs), Date.parse(pr.created_at) || Infinity)).toISOString().slice(0, 19) + 'Z';
    // run-name of ai-review.yml is written by the default branch's file, so a PR cannot produce a run that matches here
    const own = await pages(
      `/actions/workflows/ai-review.yml/runs?event=workflow_run&created=${encodeURIComponent(`>=${since}`)}`,
      x => x.workflow_runs
    );
    for (const r of own.filter(
      r =>
        r.display_title === `AI review ${run.head_repository?.full_name} ${run.head_sha}` &&
        String(r.id) !== env.GITHUB_RUN_ID
    ))
      earlier.push(...verdictJobs(await pages(`/actions/runs/${r.id}/jobs`, x => x.jobs)));
    for (const r of own.filter(
      r =>
        r.display_title !== `AI review ${run.head_repository?.full_name} ${run.head_sha}` &&
        priorHeadSha(r.display_title, run.head_repository?.full_name, shas) !== null &&
        String(r.id) !== env.GITHUB_RUN_ID
    ))
      prior.push(
        ...verdictJobs(await pages(`/actions/runs/${r.id}/jobs`, x => x.jobs))
          // the sha is one of THIS PR's own commits (from GitHub's commit list), never text parsed out of a title
          .map(j => ({ ...j, sha: priorHeadSha(r.display_title, run.head_repository?.full_name, shas) }))
      );
    // the push itself: files changed since the head whose verdict would be carried. Only looked up when a carry is possible.
    const done = j => j.conclusion === 'success' || j.conclusion === 'failure';
    const lastPrior = prior.filter(done).sort((a, b) => Date.parse(a.completed_at) - Date.parse(b.completed_at)).at(-1);
    if (lastPrior?.sha) {
      try {
        const files = await pages(`/compare/${lastPrior.sha}...${run.head_sha}`, x => x.files ?? []);
        const then = await pages(`/commits/${lastPrior.sha}/statuses`);
        // neither a protected review nor a person's stamp is carried: each counts for that one commit only
        priorProtected = hadProtectedReview(then) || stampOn(then).pass;
        deltaRisky = riskyDelta(files.length >= 300 ? null : files); // GitHub caps the file list: a capped list is unknown, so risky
      } catch (e) {
        console.log(`::warning::could not read the delta since ${lastPrior.sha} (${e.message}); treating it as risky`);
        deltaRisky = true;
      }
    }
  }
  const rerun = Number(env.GITHUB_RUN_ATTEMPT) > 1 || run.run_attempt > 1;
  const evidence = pr && !pr.draft && run.head_repository?.full_name === env.GITHUB_REPOSITORY
    ? await protectedReview(env.GITHUB_REPOSITORY, pr.number, run.head_sha, env.GITHUB_TOKEN)
    : null;
  const d = decide({
    run,
    repo: env.GITHUB_REPOSITORY,
    pr,
    issueEvents,
    statuses,
    openPulls,
    earlier,
    prior,
    rerun,
    deltaRisky,
    priorProtected,
    evidence,
  });
  // pending at once: the merge gate waits for an unfinished status instead of not seeing one
  if (d.mode === 'review') await setStatus(run.head_sha, 'pending', 'review running');
  console.log(`${d.mode}: ${d.reason}${pr ? ` (#${pr.number})` : ''}`);
  appendFileSync(
    env.GITHUB_OUTPUT,
    `mode=${d.mode}\nreason=${d.reason}\npr=${pr?.number ?? ''}\nhead=${run.head_sha}\ndrop_label=${d.dropLabel === true}\n`
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
  if (process.argv[2] === 'target') await target(event);
  else if (process.argv[2] === 'verdict') {
    const head = env.HEAD ?? event.workflow_run?.head_sha;
    if (!/^[a-f0-9]{40}$/.test(head ?? '')) throw new Error('Missing exact review head');
    const evidence = env.MODE === 'protected'
      ? await protectedReview(env.GITHUB_REPOSITORY, Number(env.PR), head, env.GITHUB_TOKEN)
      : null;
    const v = verdict({
      mode: evidence && !evidence.ok ? 'fail' : env.MODE,
      reason: evidence?.ok ? evidence.reason : evidence ? 'Protected review is no longer valid' : env.REASON,
      classify: env.CLASSIFY,
      risky: env.RISKY,
      review: env.REVIEW,
    });
    if (env.MODE === 'protected' && v.state === 'success' && env.RISKY === 'true') {
      const current = await api('/pulls/' + Number(env.PR));
      if (current.head?.sha !== head || current.state !== 'open' || current.draft) {
        throw new Error('Protected review target changed before publishing');
      }
      await api('/issues/' + current.number + '/labels', {
        method: 'POST',
        body: JSON.stringify({ labels: [PASS_LABEL] })
      });
    }
    await setStatus(head, v.state, v.description);
    console.log(`${v.state}: ${v.description}`);
    process.exit(v.state === 'success' ? 0 : 1);
  } else throw new Error('usage: target.mjs target|verdict');
}
