// @repo-wide-guard
/**
 * The startup budget steps measure against the main commit inside the tested commit, not the tip of main: main moves while
 * a PR waits, and a tip that holds a faster start fails a PR that changed nothing (#1852, #1857).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '../..');
const SCRIPT = path.join(ROOT, 'scripts/ci/startup-base.sh');
const env = {
  PATH: process.env.PATH ?? '',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.com',
} as unknown as NodeJS.ProcessEnv;

let repo: string;
let mainInside: string;
let mainTip: string;

const git = (...args: string[]) =>
  execFileSync('git', args, { cwd: repo, env, encoding: 'utf8' }).trim();
const commit = (message: string) => {
  git('commit', '-q', '--allow-empty', '-m', message);
  return git('rev-parse', 'HEAD');
};
const base = (event: string, extra: Record<string, string> = {}) =>
  spawnSync('bash', [SCRIPT], {
    cwd: repo,
    env: { ...env, GITHUB_EVENT_NAME: event, ...extra },
    encoding: 'utf8',
  });

beforeAll(() => {
  repo = mkdtempSync(path.join(tmpdir(), 'startup-base-'));
  git('init', '-q', '-b', 'main');
  mainInside = commit('main as the tested commit holds it');
  git('checkout', '-q', '-b', 'pr');
  commit('the pull request');
  git('checkout', '-q', 'main');
  mainTip = commit('main moved while the job waited');
  git('update-ref', 'refs/remotes/origin/main', mainTip);
  // the PR merge commit, made on the older main
  git('checkout', '-q', '--detach', mainInside);
  git('merge', '-q', '--no-ff', '-m', 'Merge pr into main', 'pr');
});

afterAll(() => rmSync(repo, { recursive: true, force: true }));

describe('scripts/ci/startup-base.sh', () => {
  it('pull request: the first parent of the merge commit, not the tip of main', () => {
    const r = base('pull_request');
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe(mainInside);
    expect(r.stdout.trim()).not.toBe(mainTip);
  });
  it('merge group: the base sha of the group', () => {
    const r = base('merge_group', { MQ_BASE_SHA: mainInside });
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe(mainInside);
  });
  it('a base that cannot be found fails with a message and prints no ref', () => {
    for (const r of [
      base('merge_group'),
      base('merge_group', { MQ_BASE_SHA: '0'.repeat(40) }),
      base('push'),
    ]) {
      expect(r.status).not.toBe(0);
      expect(r.stdout.trim()).toBe('');
      expect(r.stderr).toContain('::error title=startup budget baseline not found::');
    }
  });
  it('pull request: a HEAD that is not a merge commit fails', () => {
    git('checkout', '-q', '--detach', mainTip);
    const r = base('pull_request');
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('not the pull request merge commit');
  });
});

describe('ci.yml startup budget steps', () => {
  const ci = readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8');
  it('take their baseline from the script, never from the tip of main', () => {
    expect(ci).not.toMatch(/--baseline-ref origin\//);
    expect(ci.match(/base="\$\(bash scripts\/ci\/startup-base\.sh\)"/g)).toHaveLength(3);
    expect(ci.match(/--baseline-ref "\$base"/g)).toHaveLength(3);
    expect(
      ci.match(/MQ_BASE_SHA: \$\{\{ github\.event\.merge_group\.base_sha \}\}\n\s+run:/g)
    ).toHaveLength(3);
  });
  it('the dry-run job checks out the parents of the merge commit', () => {
    const job = ci.slice(ci.indexOf('\n  worker-dry-run:'));
    expect(job.slice(0, job.indexOf('Setup Node.js'))).toContain('fetch-depth: 2');
  });
});
