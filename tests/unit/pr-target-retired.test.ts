/**
 * Ruling PR-TARGET-1: GitHub blocks `pull_request_target` on public repos, so a workflow on that event never starts and reports nothing.
 * PR quality runs on `pull_request` with base-branch guards; the AI review runs from the default branch on `workflow_run`.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';
// @ts-expect-error plain .mjs without types
import { decide, findPr, verdict } from '../../.github/ai-review/target.mjs';
// @ts-expect-error plain .mjs without types
import { JOBS, judge, queuedPr } from '../../scripts/ci/pr-quality-on-head.mjs';

const WF = path.resolve(__dirname, '../../.github/workflows');
const raw = (f: string) => readFileSync(path.join(WF, f), 'utf8');
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const load = (f: string) => yaml.load(raw(f)) as any;
const code = (f: string) =>
  raw(f)
    .split('\n')
    .filter(l => !/^\s*#/.test(l))
    .join('\n');

describe('no workflow waits for an event GitHub blocks', () => {
  it.each(readdirSync(WF).filter(f => /\.ya?ml$/.test(f)))(
    '%s does not use pull_request_target',
    f => {
      expect(code(f)).not.toMatch(/^\s+(?!#)pull_request_target\s*:|^on:.*pull_request_target/m);
    }
  );
});

describe('pr-quality.yml', () => {
  const wf = load('pr-quality.yml');
  it('runs on every pull request, unfiltered, with a read-only token and no secret', () => {
    expect(Object.keys(wf.on)).toEqual(['pull_request']);
    expect(Object.keys(wf.on.pull_request)).toEqual(['types']);
    expect(Object.values(wf.permissions).every(v => v === 'read')).toBe(true);
    expect(code('pr-quality.yml')).not.toMatch(/secrets\./);
    for (const [id, j] of Object.entries<any>(wf.jobs)) {
      expect(j.if).toBeUndefined();
      // the one write: the body job posts its own commit status and runs only base-branch scripts
      expect(j.permissions).toEqual(
        id === 'pr-body'
          ? { contents: 'read', 'pull-requests': 'read', issues: 'read', statuses: 'write' }
          : undefined
      );
    }
  });
  it('asks for a pending body status only where the token can post it (not on a fork)', () => {
    const own = 'github.event.pull_request.head.repo.full_name == github.repository';
    const [check, post] = ['pr-body-check.mjs', '/statuses/$HEAD_SHA'].map(needle =>
      wf.jobs['pr-body'].steps.find((s: { run?: string }) => s.run?.includes(needle))
    );
    expect(check.env.PR_BODY_PENDING_STATUS).toBe(`\${{ ${own} && '1' || '0' }}`);
    expect(post.if).toBe(own);
    expect(post.run).toContain('-f context="PR body sections (status)"');
    // the queue gate accepts a status only from the run it judged
    expect(post.run).toContain(
      '-f target_url="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID"'
    );
  });
  it('every guard script it runs comes from the base checkout, never from the PR', () => {
    const jobs = wf.jobs;
    expect(jobs['pr-body'].steps[0].with.ref).toBe('${{ github.base_ref }}');
    for (const id of ['slop-baselines', 'capability-ratchet']) {
      const text = jobs[id].steps.map((s: { run?: string }) => s.run ?? '').join('\n');
      const ran = [...text.matchAll(/(?:node|bash) (\S+\.(?:mjs|sh))/g)].map(m => m[1]);
      expect(ran.length).toBeGreaterThan(0);
      for (const script of ran) expect(script).toMatch(/^base\//);
    }
  });
  it('the queue gate asks for exactly its job names', () => {
    expect(Object.values<any>(wf.jobs).map(j => j.name)).toEqual(JOBS);
  });
});

describe('the AI review split', () => {
  const req = load('ai-review-request.yml');
  const wf = load('ai-review.yml');
  it('the pull_request half has no token, no secret, no checkout and no artifact', () => {
    // pull_request_review (submitted/dismissed) lets a native GitHub review re-run the
    // review gate with no AI provider; it runs unprivileged like pull_request. Exact list:
    // any other trigger, or another review event type, is a deliberate gate edit.
    expect(Object.keys(req.on)).toEqual(['pull_request', 'pull_request_review']);
    expect(req.on.pull_request_review).toEqual({ types: ['submitted', 'dismissed'] });
    expect(req.permissions).toEqual({});
    expect(code('ai-review-request.yml')).not.toMatch(
      /secrets\.|github\.token|uses:|permissions: w/
    );
  });
  it('the privileged half starts only through workflow_run of that request', () => {
    expect(wf.on).toEqual({ workflow_run: { workflows: [req.name], types: ['completed'] } });
    expect(wf.permissions).toEqual({});
  });
  it('a draft of this repository costs no runner, a fork is always announced, and marking it ready asks again', () => {
    expect(req.jobs.request.if).toBe(
      'github.event.pull_request.draft == false || github.event.pull_request.head.repo.full_name != github.repository'
    );
    expect(req.on.pull_request.types).toContain('ready_for_review');
    expect(wf.jobs.target.if).toBe("github.event.workflow_run.conclusion != 'skipped'");
    // every other job hangs on `target`, so none runs when it is skipped
    for (const id of ['classify', 'review', 'verdict'])
      expect([wf.jobs[id].needs].flat(), id).toContain('target');
    expect(wf.jobs.verdict.if).toContain("needs.target.result == 'success'");
  });
  it('a new head cancels only the review it replaced; runs of one head wait for each other', () => {
    expect(wf.concurrency['cancel-in-progress']).toBe(false);
    // GitHub keeps one waiting run per group: a skipped request must not push out a real one
    expect(wf.concurrency.group).toContain(
      "github.event.workflow_run.conclusion == 'skipped' && github.run_id || github.event.workflow_run.head_sha"
    );
    // cancelling happens only when the new head's own review job starts, so a cancelled review always has a successor;
    // a job re-run by hand can be of an old head, so it never cancels
    expect(wf.jobs.review.concurrency).toEqual({
      group: 'ai-review-pr-${{ needs.target.outputs.pr }}',
      'cancel-in-progress': '${{ github.run_attempt == 1 }}',
    });
    for (const id of ['target', 'classify', 'verdict'])
      expect(wf.jobs[id].concurrency, id).toBeUndefined();
    // a replaced head stops before its `review` job exists: the last thing `classify` does is to compare the head once more
    expect(wf.jobs.review.needs).toContain('classify');
    expect(wf.jobs.review.if).toContain("needs.classify.outputs.risky == 'true'");
    expect(wf.jobs.review.if).not.toMatch(/always\(\)|cancelled\(\)|failure\(\)/);
    const last = wf.jobs.classify.steps.at(-1).run.trim().split('\n').slice(-2).join('\n');
    expect(last).toContain('now="$(gh pr view "$PR" --json headRefOid --jq .headRefOid)"');
    expect(last).toMatch(/\[ "\$now" = "\$HEAD" \] \|\| \{ .*exit 1; \}$/);
  });
  it('pushed as a draft, marked ready later without a push: that head is reviewed', () => {
    // the request job's own condition, clause by clause, on what GitHub sends
    const asks = (draft: boolean, fork = false) => {
      const holds: Record<string, boolean> = {
        'github.event.pull_request.draft == false': !draft,
        'github.event.pull_request.head.repo.full_name != github.repository': fork,
      };
      const clauses: string[] = req.jobs.request.if.split(' || ');
      expect(clauses.every(c => c in holds)).toBe(true);
      return clauses.some(c => holds[c]);
    };
    expect(asks(true)).toBe(false); // opened / synchronize as a draft
    expect(asks(false)).toBe(true); // ready_for_review, and every later push
    expect(asks(true, true)).toBe(true); // a fork, also as a draft
    // the head has only a skipped run behind it, and that never counts as a verdict
    const skipped = { conclusion: 'skipped', completed_at: '2026-12-08T10:05:00Z' };
    expect(mode()).toBe('review');
    expect(mode({ earlier: [skipped] })).toBe('review');
  });
  it('it checks out only the default branch, without credentials, and reads no artifact', () => {
    const steps = Object.values<any>(wf.jobs).flatMap(j => j.steps);
    const checkouts = steps.filter(s => s.uses?.startsWith('actions/checkout@'));
    expect(checkouts.length).toBe(4);
    for (const c of checkouts) {
      expect(c.with.ref).toBe('${{ github.event.repository.default_branch }}');
      expect(c.with['persist-credentials']).toBe(false);
      expect(c.with.repository).toBeUndefined();
    }
    expect(code('ai-review.yml')).not.toMatch(
      /download-artifact|gh run download|git (-C \S+ )?(checkout|switch|worktree|archive)/
    );
  });
  it('no event value is pasted into a shell script', () => {
    for (const s of Object.values<any>(wf.jobs).flatMap(j => j.steps))
      expect(s.run ?? '').not.toContain('${{');
  });
  it('only the review job sees the secret, and it never runs for a fork', () => {
    for (const [id, j] of Object.entries<any>(wf.jobs))
      expect(JSON.stringify(j).includes('secrets.'), id).toBe(id === 'review');
    expect(wf.jobs.review.if).toMatch(
      /^github\.event\.workflow_run\.head_repository\.full_name == github\.repository && /
    );
    expect(wf.jobs.review.permissions.statuses).toBe('read');
  });
});

const REPO = 'o/r';
const SHA = 'a'.repeat(40);
const run = (over = {}) => ({
  event: 'pull_request',
  head_sha: SHA,
  head_branch: 'feat/x',
  head_repository: { full_name: REPO },
  created_at: '2026-12-08T10:00:00Z',
  run_attempt: 1,
  ...over,
});
const pull = (over = {}) => ({
  number: 7,
  state: 'open',
  draft: false,
  labels: [] as { name: string }[],
  base: { ref: 'main' },
  head: { sha: SHA, repo: { full_name: REPO } },
  ...over,
});
const labelled = { labels: [{ name: 'ai-review-passed' }] };
const label = (created_at: string, type = 'User', event = 'labeled') => ({
  event,
  created_at,
  label: { name: 'ai-review-passed' },
  actor: { type },
});
const mode = (over = {}) =>
  decide({
    run: run(),
    repo: REPO,
    pr: pull(),
    issueEvents: [],
    statuses: [],
    earlier: [],
    rerun: false,
    deltaRisky: false, // the push touches no risky path (tests/unit/ai-review-carry-risky-delta.test.ts covers the rest)
    ...over,
  }).mode;

describe('which PR is reviewed', () => {
  it('only an open PR into main with exactly this head from exactly this repository', () => {
    expect(findPr(run(), [pull()], 'main')?.number).toBe(7);
    for (const other of [
      { state: 'closed' },
      { base: { ref: 'feat/base' } },
      { head: { sha: 'b'.repeat(40), repo: { full_name: REPO } } },
      { head: { sha: SHA, repo: { full_name: 'fork/r' } } },
      { head: { sha: SHA, repo: null } },
    ])
      expect(findPr(run(), [pull(other)], 'main')).toBeNull();
  });
  it('a new head is reviewed; no PR, a draft or another event gives no verdict at all', () => {
    expect(mode()).toBe('review');
    expect(mode({ pr: null })).toBe('none');
    expect(mode({ pr: pull({ draft: true }) })).toBe('none');
    expect(mode({ run: run({ event: 'push' }) })).toBe('none');
  });
  it('a head keeps its verdict on a label or body edit, and a re-run reviews again', () => {
    const job = (conclusion: string, at: string) => ({ conclusion, completed_at: at });
    const failed = [job('failure', '2026-12-08T10:05:00Z')];
    expect(mode({ earlier: failed })).toBe('fail');
    expect(mode({ earlier: [...failed, job('success', '2026-12-08T10:09:00Z')] })).toBe('pass');
    expect(mode({ earlier: [job('skipped', '2026-12-08T10:05:00Z')] })).toBe('review');
    expect(mode({ earlier: failed, rerun: true })).toBe('review');
  });
});

const stamp = (over = {}) => ({
  context: 'controller/review',
  state: 'success',
  created_at: '2026-12-08T10:20:00Z',
  creator: { login: 'voidengineer-911' },
  ...over,
});

// CI-SPEED-2 (D05-002): reviewed once, then only on `re-review` or on a PR labelled needs-ahmad / money / auth
describe('a new head of a PR that was reviewed before', () => {
  const job = (conclusion: string, at: string) => ({ conclusion, completed_at: at });
  const NEW = {
    run: run({ head_sha: 'c'.repeat(40) }),
    pr: pull({ head: { sha: 'c'.repeat(40), repo: { full_name: REPO } } }),
  };
  const withLabels = (...names: string[]) => ({
    pr: { ...NEW.pr, labels: names.map(name => ({ name })) },
  });
  const passed = [job('success', '2026-12-08T10:05:00Z')];
  const failed = [job('failure', '2026-12-08T10:05:00Z')];
  const reLabel = (at: string) => ({
    event: 'labeled',
    created_at: at,
    label: { name: 're-review' },
    actor: { type: 'User' },
  });
  it('the first review of a PR (no verdict on any head) is a review', () => {
    expect(mode({ ...NEW })).toBe('review');
  });
  it('a push alone carries the earlier verdict, pass or fail, with no review', () => {
    expect(mode({ ...NEW, prior: passed })).toBe('pass');
    expect(mode({ ...NEW, prior: failed })).toBe('fail');
  });
  it.each(['needs-ahmad', 'money', 'auth'])('a PR labelled %s is reviewed on every head', name => {
    expect(mode({ ...NEW, ...withLabels(name), prior: passed })).toBe('review');
  });
  it('a label that is not one of those three does not make a push reviewed', () => {
    expect(mode({ ...NEW, ...withLabels('risky-path', 'ai-review-passed'), prior: passed })).toBe(
      'pass'
    );
  });
  it('the re-review label asks for one review, on a new head and on a head that already has a verdict', () => {
    expect(mode({ ...NEW, prior: passed, issueEvents: [reLabel('2026-12-08T10:30:00Z')] })).toBe(
      'review'
    );
    expect(mode({ ...NEW, prior: failed, issueEvents: [reLabel('2026-12-08T10:30:00Z')] })).toBe(
      'review'
    );
    // same head, verdict already given, label set after it
    expect(mode({ earlier: passed, issueEvents: [reLabel('2026-12-08T10:30:00Z')] })).toBe(
      'review'
    );
    // a label older than the newest verdict has been used up
    expect(mode({ ...NEW, prior: passed, issueEvents: [reLabel('2026-12-08T10:01:00Z')] })).toBe(
      'pass'
    );
    expect(mode({ earlier: passed, issueEvents: [reLabel('2026-12-08T10:01:00Z')] })).toBe('pass');
  });
  it('a re-run reviews again, and a draft or a fork is unchanged', () => {
    expect(mode({ ...NEW, prior: passed, rerun: true })).toBe('review');
    expect(mode({ ...NEW, pr: { ...NEW.pr, draft: true }, prior: passed })).toBe('none');
    const fork = { full_name: 'fork/r' };
    expect(
      mode({
        run: run({ head_repository: fork }),
        pr: pull({ head: { sha: SHA, repo: fork } }),
        prior: passed,
      })
    ).toBe('fail');
  });
});

describe('no job that runs PR code may write to the PR', () => {
  // With one of these a PR's own script could post a review status, set a label or push: it could approve itself.
  const WRITES = ['statuses', 'checks', 'contents', 'pull-requests'];
  const TRUSTED_REF =
    /^\$\{\{ github\.(base_ref|event\.pull_request\.base\.(ref|sha)|event\.repository\.default_branch) \}\}$/;
  /** Known exception, to be removed: it comments its report on the PR with `pull-requests: write` after running the PR's script. */
  const KNOWN = ['blast-radius.yml:blast-radius'];
  type Job = {
    permissions?: string | Record<string, string>;
    steps?: Array<{ uses?: string; with?: { ref?: string } }>;
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const offenders = (file: string, wf: any) =>
    Object.entries<Job>(wf.jobs)
      .filter(([, j]) => {
        const perms = j.permissions ?? wf.permissions ?? {};
        const writes =
          typeof perms === 'string'
            ? perms === 'write-all'
            : WRITES.some(p => perms[p] === 'write');
        const runsPrCode = (j.steps ?? []).some(
          s =>
            s.uses?.startsWith('./') ||
            (s.uses?.startsWith('actions/checkout@') && !TRUSTED_REF.test(s.with?.ref ?? ''))
        );
        return writes && runsPrCode;
      })
      .map(([id]) => `${file}:${id}`);
  it('in any workflow a pull request or the merge queue starts', () => {
    const found = readdirSync(WF)
      .filter(f => /\.ya?ml$/.test(f))
      .flatMap(f => {
        const wf = load(f);
        const on =
          typeof wf.on === 'object' && !Array.isArray(wf.on) ? Object.keys(wf.on) : [wf.on].flat();
        return on.some((e: string) =>
          ['pull_request', 'pull_request_target', 'merge_group'].includes(e)
        )
          ? offenders(f, wf)
          : [];
      });
    expect(found).toEqual(KNOWN);
  });
  it('the check sees job-level and inherited permissions, and trusts only a base-branch checkout', () => {
    const job = (ref?: string, permissions?: object) => ({
      permissions,
      steps: [{ uses: 'actions/checkout@x', with: { ref } }],
    });
    const w = { statuses: 'write' };
    expect(offenders('f', { permissions: w, jobs: { a: job() } })).toEqual(['f:a']);
    expect(offenders('f', { jobs: { a: job(undefined, w) } })).toEqual(['f:a']);
    expect(offenders('f', { permissions: 'write-all', jobs: { a: job() } })).toEqual(['f:a']);
    expect(
      offenders('f', { jobs: { a: job('${{ github.event.pull_request.head.sha }}', w) } })
    ).toEqual(['f:a']);
    expect(offenders('f', { jobs: { a: job('${{ github.base_ref }}', w) } })).toEqual([]);
    expect(
      offenders('f', { permissions: w, jobs: { a: job(undefined, { contents: 'read' }) } })
    ).toEqual([]);
  });
});

describe('a cancelled pull-request run leaves no job waiting for a runner', () => {
  // A job whose `if` has always() without !cancelled() survives the cancel and holds the concurrency group the next push needs.
  it.each(readdirSync(WF).filter(f => /\.ya?ml$/.test(f)))('%s', f => {
    const wf = load(f);
    if (!wf.on || typeof wf.on !== 'object' || !('pull_request' in wf.on)) return;
    const survivors = Object.entries<{ if?: string }>(wf.jobs)
      .filter(([, j]) => /always\(\)/.test(j.if ?? '') && !/!cancelled\(\)/.test(j.if ?? ''))
      .filter(([, j]) => !/event_name (!= 'pull_request'|== '(schedule|push)')/.test(j.if ?? ''))
      .map(([id]) => id);
    expect(survivors).toEqual([]);
  });
});

describe('a maintainer label', () => {
  const after = '2026-12-08T10:30:00Z';
  const statuses = [stamp()];
  it('passes a head only together with a controller stamp on exactly that commit', () => {
    const pr = pull(labelled);
    const issueEvents = [label(after)];
    expect(mode({ pr, issueEvents, statuses })).toBe('pass');
    expect(mode({ pr, issueEvents })).toBe('review');
    expect(mode({ pr, issueEvents, statuses: [stamp({ creator: { login: 'x' } })] })).toBe(
      'review'
    );
    expect(mode({ pr, issueEvents, statuses: [stamp({ state: 'failure' })] })).toBe('review');
  });
  it('a label set by a workflow token never counts', () => {
    expect(mode({ pr: pull(labelled), issueEvents: [label(after, 'Bot')], statuses })).toBe(
      'review'
    );
  });
  it('a later bot label does not inherit an older person label, and a removed one is gone', () => {
    const events = [label(after), label('2026-12-08T10:40:00Z', 'Bot')];
    expect(mode({ pr: pull(labelled), issueEvents: events, statuses })).toBe('review');
    expect(mode({ pr: pull(), issueEvents: [label(after)], statuses })).toBe('review');
  });
});

describe('a fork', () => {
  const fork = { full_name: 'fork/r' };
  const pr = (over = {}) => pull({ head: { sha: SHA, repo: fork }, ...over });
  it('is never reviewed with the secret: red until a maintainer stamps and labels this commit', () => {
    const f = run({ head_repository: fork });
    const issueEvents = [label('2026-12-08T10:30:00Z')];
    expect(mode({ run: f, pr: pr() })).toBe('fail');
    expect(mode({ run: f, pr: pr(), rerun: true })).toBe('fail');
    expect(mode({ run: f, pr: pr(labelled), issueEvents })).toBe('fail');
    expect(mode({ run: f, pr: pr(labelled), issueEvents, statuses: [stamp()] })).toBe('pass');
  });
});

describe('the published verdict', () => {
  const v = (over = {}) =>
    verdict({ mode: 'review', classify: 'success', risky: 'true', review: 'success', ...over })
      .state;
  it('is a success only for a finished review or an all-safe diff', () => {
    expect(v()).toBe('success');
    expect(v({ risky: 'false', review: 'skipped' })).toBe('success');
  });
  it.each([
    { review: 'failure' },
    { review: 'cancelled' },
    { review: 'skipped' },
    { review: undefined },
    { classify: 'failure', risky: '', review: 'skipped' },
    { classify: 'cancelled', risky: 'false', review: 'skipped' },
    { risky: '', review: 'skipped' },
    { mode: 'fail' },
    { mode: '' },
  ])('%j is a failure', over => expect(v(over)).toBe('failure'));
});

describe('the merge queue asks for the PR quality run', () => {
  const r = (over = {}) => ({
    id: 1,
    event: 'pull_request',
    status: 'completed',
    conclusion: 'success',
    created_at: '2026-12-08T10:00:00Z',
    ...over,
  });
  const jobs = JOBS.map((name: string) => ({ name, conclusion: 'success' }));
  it('reads the PR number from the queue branch', () => {
    expect(queuedPr(`refs/heads/gh-readonly-queue/main/pr-1034-${SHA}`)).toBe(1034);
    expect(queuedPr('refs/heads/main')).toBeNull();
    expect(queuedPr(undefined)).toBeNull();
  });
  it('passes on a green run with all three jobs', () => {
    expect(judge([r()], jobs).ok).toBe(true);
  });
  it('a missing run is never green (39 PRs merged that way)', () => {
    expect(judge([], []).ok).toBe(false);
    expect(judge([r({ event: 'pull_request_target' })], jobs).ok).toBe(false);
  });
  it.each(['startup_failure', 'failure', 'cancelled', 'skipped'])('%s fails', conclusion => {
    expect(judge([r({ conclusion })], jobs).ok).toBe(false);
  });
  it('the newest run decides, and an unfinished one is waited for', () => {
    const newer = { id: 2, created_at: '2026-12-08T11:00:00Z' };
    expect(judge([r({ ...newer, conclusion: 'failure' }), r()], jobs).ok).toBe(false);
    expect(judge([r(), r({ ...newer, status: 'in_progress' })], jobs)).toMatchObject({
      ok: false,
      wait: true,
    });
  });
  it('a green run without one of the jobs fails', () => {
    expect(judge([r()], jobs.slice(1)).ok).toBe(false);
    expect(
      judge([r()], [...jobs.slice(1), { name: JOBS[0], conclusion: 'skipped' }]).message
    ).toContain(JOBS[0]);
  });
  it('is wired into the required check on a merge group', () => {
    const gate = load('ci.yml').jobs['merge-queue-gate'];
    const step = gate.steps.find((s: { run?: string }) =>
      s.run?.includes('node scripts/ci/pr-quality-on-head.mjs')
    );
    expect(step.if).toBe("github.event_name == 'merge_group'");
    expect(step['continue-on-error']).toBeUndefined();
    expect(gate.permissions).toEqual({
      contents: 'read',
      actions: 'read',
      'pull-requests': 'read',
      statuses: 'read',
    });
  });
});
