/**
 * Ruling DEPLOY-GAP-1222. GitHub keeps ONE waiting run per deploy group: push B replaced the waiting API deploy of push A, B's own diff did
 * not touch the API, and A (#1582, money) never went live. Here: the plan compares from the live commit, and the scheduled check finds an app
 * that lacks a merged change and is red so that somebody is told. Git is real (a temporary repo); the live commit and GitHub are stand-ins.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import yaml from 'js-yaml';
// @ts-expect-error plain .mjs without types
import { HEALTH, liveCommit } from '../../scripts/ci/deploy-live.mjs';
// @ts-expect-error plain .mjs without types
import { computePlan, ensureCommit, isAncestor, planRange } from '../../scripts/ci/deploy-plan.mjs';
// @ts-expect-error plain .mjs without types
import { checkAll, deployApps } from '../../scripts/ci/deploy-gap.mjs';

const WF = path.resolve(__dirname, '../../.github/workflows');
const LOCK = JSON.stringify({ packages: { '': {}, 'node_modules/x': { version: '1' } } });

let dir: string;
let BASE: string; // live
let A: string; // changes the API and accounts
let B: string; // changes only web (and a workflow file)
let SIDE: string; // a commit that is not on main
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
const git = (...args: string[]) =>
  execFileSync('git', args, { cwd: dir, encoding: 'utf8', env, stdio: 'pipe' }).trim();
const commit = (subject: string, files: Record<string, string>) => {
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    writeFileSync(path.join(dir, f), text);
    git('add', f);
  }
  git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', subject);
  return git('rev-parse', 'HEAD');
};

beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'deploy-gap-'));
  git('init', '-q', '-b', 'main');
  BASE = commit('base', { 'package-lock.json': LOCK, 'apps/api/src/a.ts': '1' });
  A = commit('A', { 'apps/api/src/a.ts': '2', 'apps/accounts/src/a.ts': '2' });
  B = commit('B', { 'apps/web/src/b.ts': '1', '.github/workflows/cf-api-deploy.yml': '1' });
  git('checkout', '-q', '-b', 'side', BASE);
  SIDE = commit('side', { 'apps/api/src/s.ts': '1' });
  git('checkout', '-q', 'main');
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('deploy-plan compares from the live commit', () => {
  const plan = (app: string, sha: string, live: string | null, event = 'push') =>
    computePlan(
      { app, event, sha },
      { git, liveCommit: async () => ({ commit: live, detail: 'test' }) }
    );
  it('push A changed the API and its run was replaced; push B changes only web: B still deploys the API', async () => {
    const r = await plan('api', B, BASE);
    expect(r.deploy).toBe(true);
    expect(r.reason).toContain('apps/api/src/a.ts');
    // what the old comparison (this push only) said
    expect(planRange({ app: 'api', before: A, sha: B }, git).deploy).toBe(false);
  });
  it('once A is live, B does not deploy the API again', async () => {
    expect((await plan('api', B, A)).deploy).toBe(false);
    expect((await plan('web', B, A)).deploy).toBe(true);
  });
  it('deploys when the live commit is unknown or not on this history', async () => {
    expect((await plan('api', B, null)).deploy).toBe(true);
    expect((await plan('api', B, SIDE)).deploy).toBe(true);
  });
  it('an old run never deploys over a newer live commit, unless started by hand', async () => {
    expect((await plan('api', A, B)).deploy).toBe(false);
    expect((await plan('api', A, A)).deploy).toBe(false);
    expect((await plan('api', A, B, 'workflow_dispatch')).deploy).toBe(true);
  });
  it('[force-deploy] ships an unchanged app, also again, but a re-run of it never goes over a newer live commit', async () => {
    git('checkout', '-q', '-b', 'forced', B);
    const forced = commit('ci: redeploy [force-deploy]', { 'docs/f.md': '1' });
    const newer = commit('next', { 'docs/g.md': '1' });
    git('checkout', '-q', 'main');
    expect((await plan('api', forced, B)).deploy).toBe(true);
    expect((await plan('api', forced, forced)).deploy).toBe(true);
    expect((await plan('api', forced, newer)).deploy).toBe(false);
  });
});

type Run = {
  id: number;
  head_sha: string;
  status: string;
  conclusion: string | null;
  created_at: string;
  run_started_at?: string;
};
const run = (over: Partial<Run> = {}): Run => ({
  id: 7,
  head_sha: A,
  status: 'completed',
  conclusion: 'cancelled',
  created_at: '2026-12-22T11:00:00Z',
  ...over,
});

describe('deploy-gap: an app that lacks a merged change is red', () => {
  /** Live = `live` for the apps in `runs`, B for the rest; main = B. */
  const check = async (
    runs: Record<string, Run[]>,
    over: Record<string, unknown> = {},
    live = BASE
  ) => {
    const { results, ok } = await checkAll(
      { sha: B },
      {
        apps: ['accounts', 'api'],
        now: () => Date.parse('2026-12-22T12:00:00Z'),
        liveCommit: async (a: string) => ({ commit: runs[a] ? live : B, detail: 'test' }),
        ensureCommit: (s: string) => ensureCommit(s, git),
        isAncestor: (a: string, b: string) => isAncestor(a, b, git),
        planRange: (a: object) => planRange(a, git),
        deployRuns: async (a: string) => runs[a] ?? [],
        ...over,
      }
    );
    const of = (app: string) =>
      results.find((r: { app: string }) => r.app === app) as { state: string; detail: string };
    return { ok, accounts: of('accounts').state, api: of('api').state, detail: of('api').detail };
  };

  it("B never started the API workflow and A's run was cancelled: red, with the run and the command", async () => {
    const r = await check({ api: [run()] });
    expect(r).toMatchObject({ ok: false, accounts: 'ok', api: 'gap' });
    expect(r.detail).toContain('apps/api/src/a.ts');
    expect(r.detail).toContain('run 7 ended cancelled');
    expect(r.detail).toContain('gh workflow run cf-api-deploy.yml --ref main');
  });
  it('red after a failed or rolled back deploy, and after a green run that shipped nothing', async () => {
    for (const conclusion of ['failure', 'success'])
      expect(await check({ api: [run({ conclusion })] })).toMatchObject({ ok: false, api: 'gap' });
  });
  it('green when everything is live, or when only files the app is not built from changed', async () => {
    expect(await check({})).toMatchObject({ ok: true, accounts: 'ok', api: 'ok' });
    expect(await check({ api: [run()] }, {}, A)).toMatchObject({ ok: true, api: 'ok' });
  });
  it('green while a deploy is waiting or running, red when it has been open for hours', async () => {
    const open = run({ id: 8, status: 'queued', conclusion: null });
    expect(await check({ api: [open, run()] })).toMatchObject({ ok: true, api: 'deploying' });
    const stuck = { ...open, created_at: '2026-12-22T08:00:00Z' };
    expect(await check({ api: [stuck, run()] })).toMatchObject({ ok: false, api: 'gap' });
    // started again just now: the run keeps its old created_at
    const again = { ...stuck, run_started_at: '2026-12-22T11:30:00Z' };
    expect(await check({ api: [again] })).toMatchObject({ ok: true, api: 'deploying' });
  });
  it('an open run of a commit that lacks the change too hides nothing: red, unless another open run carries it', async () => {
    const old = run({ id: 9, status: 'in_progress', conclusion: null, head_sha: BASE });
    const r = await check({ api: [old] });
    expect(r).toMatchObject({ ok: false, api: 'gap' });
    expect(r.detail).toContain('run 9 is open but deploys');
    const waiting = run({ id: 10, status: 'queued', conclusion: null });
    expect(await check({ api: [old, waiting] })).toMatchObject({ ok: true, api: 'deploying' });
  });
  it('main moved on before the check ran: a waiting run of the newer commit carries the change', async () => {
    git('checkout', '-q', '-b', 'moved', B);
    const C = commit('C', { 'apps/api/src/a.ts': '3' });
    git('checkout', '-q', 'main');
    const waiting = run({ id: 11, status: 'queued', conclusion: null, head_sha: C });
    expect(await check({ api: [waiting] })).toMatchObject({ ok: true, api: 'deploying' });
  });
  it('red when the live commit is not on main', async () => {
    expect(await check({ api: [run()] }, {}, SIDE)).toMatchObject({ ok: false, api: 'gap' });
  });
  it('an unknown live commit or an API error is a gap, never green', async () => {
    const boom = async () => {
      throw new Error('boom');
    };
    const unknown = async () => ({ commit: null, detail: 'down' });
    for (const over of [{ liveCommit: unknown }, { deployRuns: boom }])
      expect((await check({ api: [run()] }, over)).ok).toBe(false);
  });
});

describe('the live commit', () => {
  const sleep = async () => {};
  it('comes from /health, after a retry when one request is lost', async () => {
    let n = 0;
    const fetchHealth = async () => {
      if (n++ === 0) throw new Error('reset');
      return { status: 200, body: JSON.stringify({ commit: 'c'.repeat(40) }) };
    };
    expect((await liveCommit('api', { fetchHealth, sleep })).commit).toBe('c'.repeat(40));
  });
  it('for a static site comes from the newest run whose deploy JOB succeeded, not from a green run that skipped it', async () => {
    const runs = [
      { id: 3, status: 'completed', head_sha: 'skipped' },
      { id: 2, status: 'completed', head_sha: 'shipped' },
    ];
    const api = async (p: string) =>
      p.includes('/workflows/')
        ? { workflow_runs: runs }
        : { jobs: [{ name: 'deploy', conclusion: p.includes('/3/') ? 'skipped' : 'success' }] };
    const live = await liveCommit('docs', { api, sleep });
    expect(live.commit).toBe('shipped');
    expect(live.detail).toContain('a rollback by hand is not seen');
  });
  it('is unknown, never a guess, when nothing answers', async () => {
    const fetchHealth = async () => ({ status: 503, body: '' });
    expect((await liveCommit('api', { fetchHealth, sleep })).commit).toBeNull();
  });
});

describe('the wiring', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const load = (f: string) => yaml.load(readFileSync(path.join(WF, f), 'utf8')) as any;
  const apps: string[] = deployApps();
  it('covers every deploy workflow', () => {
    const files = readdirSync(WF).filter(f => /^cf-.+-deploy\.yml$/.test(f));
    expect(files.length).toBeGreaterThan(8);
    expect(apps).toHaveLength(files.length);
  });
  it.each(apps)('%s: the plan job can learn what is live', app => {
    const plan = load(`cf-${app}-deploy.yml`).jobs.plan;
    const step = plan.steps.find((s: { id?: string }) => s.id === 'plan');
    // the whole history, or a live commit from before this push cannot be compared
    expect(plan.steps[0].with['fetch-depth']).toBe(0);
    if (HEALTH[app]) {
      expect(readFileSync(path.join(WF, `cf-${app}-deploy.yml`), 'utf8')).toContain(
        `${HEALTH[app]}|200`
      );
    } else {
      // without these the live commit is unknown and every push would deploy, with nothing red to show it
      expect(step.env.GITHUB_TOKEN).toBe('${{ github.token }}');
      expect(plan.permissions).toEqual({ contents: 'read', actions: 'read' });
    }
  });
  it('the scheduled check runs only for main and can only read: it never starts a deploy', () => {
    const wf = load('cf-deploy-gap.yml');
    expect(Object.keys(wf.on).sort()).toEqual(['schedule', 'workflow_dispatch']);
    expect(wf.jobs.check.if).toContain("github.ref == 'refs/heads/main'");
    expect(wf.jobs.check.permissions).toEqual({ contents: 'read', actions: 'read' });
    expect(JSON.stringify(wf.jobs.check)).not.toMatch(/secrets\.|environment/);
    const step = wf.jobs.check.steps.at(-1);
    expect(step.run).toBe('node scripts/ci/deploy-gap.mjs --sha "$GITHUB_SHA"');
    expect(step.env.GITHUB_TOKEN).toBe('${{ github.token }}');
  });
});
