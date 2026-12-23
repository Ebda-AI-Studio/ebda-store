/**
 * Ruling PR-TARGET-1: the review scripts as the workflows start them, against a local stand-in for the GitHub API. What they READ decides as much
 * as how they judge it, so these cases run the whole script: which commit an approval is for, and which PR a run belongs to.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '../..');
const REPO = 'o/r';
const ONE = 'a'.repeat(40);
const TWO = 'b'.repeat(40);
type Answer = (url: URL) => unknown;

let server: Server | undefined;
let dir: string | undefined;
afterEach(() => {
  server?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

/** Runs a script; `answer` gives the JSON for a path below /repos/o/r, undefined = 404. */
async function start(args: string[], answer: Answer, env: Record<string, string>) {
  const posts: { path: string; state: string }[] = [];
  server = createServer((req, res) => {
    const url = new URL((req.url ?? '').replace(`/repos/${REPO}`, ''), 'http://x');
    let sent = '';
    req.on('data', c => (sent += c));
    req.on('end', () => {
      if (req.method === 'POST') posts.push({ path: url.pathname, ...JSON.parse(sent) });
      const json = req.method === 'POST' ? {} : answer(url);
      res.writeHead(json === undefined ? 404 : 200).end(JSON.stringify(json ?? {}));
    });
  });
  await new Promise<void>(done => server!.listen(0, '127.0.0.1', done));
  dir = mkdtempSync(path.join(tmpdir(), 'review-api-'));
  const out = path.join(dir, 'output');
  writeFileSync(out, '');
  const child = spawn('node', args, {
    cwd: ROOT,
    env: {
      PATH: process.env.PATH,
      GITHUB_API_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      GITHUB_REPOSITORY: REPO,
      GITHUB_TOKEN: 'none',
      GITHUB_OUTPUT: out,
      ...env,
    },
  });
  let log = '';
  child.stdout.on('data', c => (log += c));
  child.stderr.on('data', c => (log += c));
  const code = await new Promise<number | null>(done => child.on('close', done));
  return { code, log, posts, output: readFileSync(out, 'utf8') };
}

describe('AI review target', () => {
  const at = (hour: number) => `2026-12-08T${hour}:00:00Z`;
  const runOf = (sha: string, repo: string, created_at: string) => ({
    event: 'pull_request',
    head_sha: sha,
    head_branch: 'x',
    head_repository: { full_name: repo, owner: { login: repo.split('/')[0] } },
    created_at,
    run_attempt: 1,
  });
  const pull = (number: number, repo: string, labels: string[] = []) => ({
    number,
    state: 'open',
    draft: false,
    labels: labels.map(name => ({ name })),
    base: { ref: 'main' },
    head: { sha: TWO, repo: { full_name: repo } },
  });
  const stamp = {
    context: 'controller/review',
    state: 'success',
    created_at: at(11),
    creator: { login: 'voidengineer-911' },
  };
  const target = async (
    repo: string,
    o: {
      labels?: string[];
      stamped?: string;
      ours?: boolean;
      verdicts?: string[];
      /** how the review and the verdict of the PR's EARLIER head ended */
      earlierHead?: { review: string; verdict: string };
      /** how the `AI review` job of this head's earlier run ended */
      review?: string;
    } = {}
  ) => {
    const run = runOf(TWO, repo, at(12));
    const mine = pull(7, repo, o.labels);
    const eventFile = path.join(mkdtempSync(path.join(tmpdir(), 'review-event-')), 'event.json');
    writeFileSync(
      eventFile,
      JSON.stringify({ workflow_run: run, repository: { default_branch: 'main' } })
    );
    const r = await start(
      ['.github/ai-review/target.mjs', 'target'],
      url => {
        const p = url.pathname;
        if (p === '/pulls')
          return url.searchParams.has('head') ? [mine] : [mine, ...(o.ours ? [pull(8, REPO)] : [])];
        if (p === '/issues/7/events')
          return [
            {
              event: 'labeled',
              created_at: at(11),
              label: { name: 'ai-review-passed' },
              actor: { type: 'User' },
            },
          ];
        if (p.startsWith('/commits/')) return p.includes(o.stamped ?? 'none') ? [stamp] : [];
        // the PR's own commits: the script reads them to find verdicts of its earlier heads
        if (p === '/pulls/7/commits') return [{ sha: ONE }, { sha: TWO }];
        if (p === '/actions/runs')
          return { workflow_runs: [runOf(TWO, repo, at(10)), runOf(TWO, repo, at(12))] };
        if (p === '/actions/workflows/ai-review.yml/runs')
          return {
            workflow_runs: [
              ...(o.verdicts ?? []).map((from, i) => ({
                id: i + 1,
                display_title: `AI review ${from} ${TWO}`,
              })),
              ...(o.earlierHead ? [{ id: 50, display_title: `AI review ${repo} ${ONE}` }] : []),
            ],
          };
        if (p === `/compare/${ONE}...${TWO}`)
          return { files: [{ filename: 'docs/a.md', status: 'modified' }] };
        if (/^\/actions\/runs\/\d+\/jobs$/.test(p)) {
          const h = p.includes('/50/') ? o.earlierHead! : { review: o.review, verdict: 'failure' };
          return {
            jobs: [
              { name: 'AI review', conclusion: h.review ?? 'failure', completed_at: at(10) },
              { name: 'AI review verdict', conclusion: h.verdict, completed_at: at(10) },
            ],
          };
        }
        return undefined;
      },
      { GITHUB_EVENT_PATH: eventFile, GITHUB_RUN_ID: '99', GITHUB_RUN_ATTEMPT: '1' }
    );
    rmSync(path.dirname(eventFile), { recursive: true, force: true });
    expect(r.code, r.log).toBe(0);
    return { ...r, mode: /^mode=(.*)$/m.exec(r.output)?.[1] };
  };

  it.each([REPO, 'fork/r'])(
    '%s: an approval counts for the stamped commit only, also when the head was on the branch before',
    async repo => {
      const labels = ['ai-review-passed'];
      expect((await target(repo, { labels, stamped: ONE })).mode).toBe(
        repo === REPO ? 'review' : 'fail'
      );
      expect((await target(repo, { labels, stamped: TWO })).mode).toBe('pass');
    }
  );
  it('a commit that is also the head of our own PR gets no verdict from a fork', async () => {
    const r = await target('fork/r', { ours: true });
    expect(r.mode).toBe('none');
    expect(r.posts).toEqual([]);
    expect((await target('fork/r')).mode).toBe('fail');
  });
  it('an earlier verdict stands only for a PR from the same repository', async () => {
    expect((await target(REPO, { verdicts: ['fork/r'] })).mode).toBe('review');
    expect((await target(REPO, { verdicts: [REPO] })).mode).toBe('fail');
  });
  it('a verdict of an earlier head is carried, unless a person stamped that one commit', async () => {
    const earlierHead = { review: 'success', verdict: 'success' };
    expect((await target(REPO, { earlierHead })).mode).toBe('pass');
    // a stamp counts for one head only: the next head is reviewed itself
    expect((await target(REPO, { earlierHead, stamped: ONE })).mode).toBe('review');
  });
  it('a review a newer push cancelled is no verdict, on an earlier head or on this one', async () => {
    const failed = { review: 'failure', verdict: 'failure' };
    const cancelled = { review: 'cancelled', verdict: 'failure' };
    expect((await target(REPO, { earlierHead: failed })).mode).toBe('fail');
    expect((await target(REPO, { earlierHead: cancelled })).mode).toBe('review');
    expect((await target(REPO, { verdicts: [REPO], review: 'cancelled' })).mode).toBe('review');
  });
  it('the run name it looks for is the one ai-review.yml writes', () => {
    expect(readFileSync(path.join(ROOT, '.github/workflows/ai-review.yml'), 'utf8')).toContain(
      'run-name: AI review ${{ github.event.workflow_run.head_repository.full_name }} ${{ github.event.workflow_run.head_sha }}\n'
    );
  });
});

describe('PR quality on the queued head', () => {
  const head = (repo: string) => ({
    sha: ONE,
    ref: 'x',
    user: { login: repo.split('/')[0] },
    repo: { full_name: repo },
  });
  const green = (repo: string, over = {}) => ({
    id: 2,
    event: 'pull_request',
    status: 'completed',
    conclusion: 'success',
    created_at: '2026-12-08T11:00:00Z',
    head_sha: ONE,
    head_branch: 'x',
    head_repository: { full_name: repo },
    pull_requests: repo === REPO ? [{ number: 7, base: { ref: 'main' } }] : [],
    ...over,
  });
  const ask = (repo: string, runs: unknown[], twins: unknown[] = [], statuses: unknown[] = []) =>
    start(
      ['scripts/ci/pr-quality-on-head.mjs'],
      url => {
        const me = { number: 7, base: { ref: 'main' }, head: head(repo) };
        if (url.pathname === `/commits/${ONE}/status`) return { statuses };
        if (url.pathname === '/pulls/7') return me;
        if (url.pathname === '/pulls') return [me, ...twins];
        if (url.pathname === '/actions/workflows/pr-quality.yml/runs')
          return { workflow_runs: runs };
        if (url.pathname.endsWith('/jobs'))
          return {
            jobs: ['PR body sections', 'Slop baselines', 'Capability baselines'].map(name => ({
              name,
              conclusion: 'success',
            })),
          };
        return undefined;
      },
      { HEAD_REF: `refs/heads/gh-readonly-queue/main/pr-7-${TWO}`, RETRY_MS: '1' }
    );

  it.each([REPO, 'fork/r'])('%s: a green run of this PR passes', async repo => {
    const r = await ask(repo, [green(repo)]);
    expect(r.code, r.log).toBe(0);
  });
  it.each([
    ['another PR', { pull_requests: [{ number: 8, base: { ref: 'other' } }] }],
    ['another branch', { head_branch: 'y', pull_requests: [] }],
    ['another repository', { head_repository: { full_name: 'fork/r' }, pull_requests: [] }],
  ])('a newer green run of %s does not stand in for our red one', async (_name, over) => {
    const red = green(REPO, { id: 1, conclusion: 'failure', created_at: '2026-12-08T10:00:00Z' });
    expect((await ask(REPO, [red, green(REPO, over)])).code).toBe(1);
    expect((await ask(REPO, [green(REPO, over)])).code).toBe(1);
  });
  it('a second PR from the same branch at the same commit is refused, at an older commit it is not', async () => {
    const twin = (sha: string) => ({ number: 8, state: 'closed', head: { ...head(REPO), sha } });
    const r = await ask(REPO, [green(REPO)], [twin(ONE)]);
    expect(r.code).toBe(1);
    expect(r.log).toContain('#8');
    expect((await ask(REPO, [green(REPO)], [twin(TWO)])).code).toBe(0);
  });
  // green() is run 2; a status is on the commit, so another PR on the same commit may have posted the latest one
  it.each([
    ['pending', 2, 1],
    ['failure', 2, 1],
    ['success', 2, 0],
    ['success', 3, 1],
    ['success', 12, 1],
  ])('green jobs with a %s body status from run %i: exit %i', async (state, run, code) => {
    const status = {
      context: 'PR body sections (status)',
      state,
      description: 'missing section',
      target_url: `https://github.com/${REPO}/actions/runs/${run}`,
    };
    const r = await ask(REPO, [green(REPO)], [], [status]);
    expect(r.code, r.log).toBe(code);
  });
});

describe('PR description check for Dependabot', () => {
  const commit = (over = {}) => ({
    author: { login: 'dependabot[bot]' },
    committer: { login: 'web-flow' },
    commit: { verification: { verified: true } },
    ...over,
  });
  const check = (user: unknown, commits: unknown[], repo = REPO, env = {}) =>
    start(
      ['.github/pr-quality/pr-body-check.mjs'],
      url => {
        if (url.pathname === '/pulls/7')
          return { user, commits: commits.length, head: { repo: { full_name: repo } } };
        if (url.pathname === '/pulls/7/commits') return commits;
        return undefined;
      },
      {
        PR: '7',
        PR_TITLE: 'build(deps): bump x',
        PR_BRANCH: 'dependabot/npm_and_yarn/x',
        PR_BODY: 'Bumps x from 1 to 2.',
        ...env,
      }
    );
  const bot = { login: 'dependabot[bot]', type: 'Bot' };
  it('its own PR needs no hand-written sections', async () => {
    const r = await check(bot, [commit(), commit()]);
    expect(r.code, r.log).toBe(0);
  });
  // the workflow's post step fails closed on a missing state, so the exempt path must write one too
  it('with the pending flag its own PR writes state=success', async () => {
    const r = await check(bot, [commit()], REPO, { PR_BODY_PENDING_STATUS: '1' });
    expect(r.code, r.log).toBe(0);
    expect(r.output).toContain('state=success');
  });
  it.each([
    ['a person with the same title and branch', { login: 'someone', type: 'User' }, [commit()]],
    ['a commit by a person on its branch', bot, [commit(), commit({ author: { login: 'me' } })]],
    ['a commit not made by GitHub', bot, [commit({ committer: { login: 'me' } })]],
    ['an unsigned commit', bot, [commit({ commit: { verification: { verified: false } } })]],
    ['no readable commit', bot, []],
  ])('%s: the rules apply in full', async (_name, user, commits) => {
    const r = await check(user, commits);
    expect(r.code).toBe(1);
    expect(r.log).toContain('missing section "## Verified"');
  });
  it('from another repository the rules apply in full', async () =>
    expect((await check(bot, [commit()], 'fork/r')).code).toBe(1));
});
