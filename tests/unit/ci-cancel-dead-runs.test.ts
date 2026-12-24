/**
 * CI-DEAD-RUNS-1222: closing a PR cancels the waiting runs of commits that head no open PR, and nothing else. The script runs
 * against a stub `gh` that serves fixed runs and records every cancel.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import yaml from 'js-yaml';

const ROOT = path.resolve(__dirname, '../..');
const SCRIPT = path.join(ROOT, 'scripts/ci/cancel-dead-runs.sh');
const LIVE = 'a'.repeat(40);
const DEAD = 'd'.repeat(40);

const run = (id: number, event: string, sha: string, name = 'CI', file = 'ci.yml') => ({
  id,
  event,
  name,
  path: `.github/workflows/${file}`,
  display_title: 't',
  head_sha: sha,
});
const RUNS = [
  run(1, 'pull_request', LIVE),
  run(2, 'pull_request', DEAD),
  run(3, 'workflow_run', LIVE, `AI review o/r ${DEAD}`, 'ai-review.yml'),
  run(4, 'workflow_run', DEAD, `AI review o/r ${LIVE}`, 'ai-review.yml'),
  run(5, 'push', DEAD),
  run(6, 'merge_group', DEAD),
  run(7, 'workflow_run', DEAD, `Deploy ${DEAD}`, 'cf-api-deploy.yml'),
  run(8, 'pull_request', DEAD, 'CI full tier (pre-merge)', 'ci-full-pr.yml'),
  run(9, 'workflow_dispatch', DEAD),
];

const STUB = `#!/usr/bin/env bash
url=""; q=""
while [ $# -gt 0 ]; do case "$1" in --jq) q="$2"; shift ;; repos/*) url="$1" ;; esac; shift; done
case "$url" in
  */cancel) echo "$url" >> "$T/cancelled" ;;
  */actions/runs*) jq -c "$q" "$T/runs.json" ;;
  */pulls*) [ -z "\${FAIL_PULLS:-}" ] || exit 1; jq -r "$q" "$T/pulls.json" ;;
esac
`;

let dir = '';
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'dead-runs-'));
  writeFileSync(path.join(dir, 'gh'), STUB);
  chmodSync(path.join(dir, 'gh'), 0o755);
  writeFileSync(path.join(dir, 'runs.json'), JSON.stringify({ workflow_runs: RUNS }));
  writeFileSync(path.join(dir, 'pulls.json'), JSON.stringify([{ head: { sha: LIVE } }]));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const sweep = (env: Record<string, string> = {}) =>
  spawnSync('bash', [SCRIPT, 'o/r'], {
    encoding: 'utf8',
    env: { ...process.env, T: dir, GH_BIN: path.join(dir, 'gh'), ...env },
  });
const cancelled = () => {
  const f = path.join(dir, 'cancelled');
  if (!existsSync(f)) return [];
  return readFileSync(f, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(u => Number(u.split('/').at(-2)))
    .sort();
};

describe('cancel-dead-runs.sh', () => {
  it('cancels only the PR and AI-review runs of dead heads: never main, queue, deploy or its own workflow', () => {
    const r = sweep();
    expect(r.status, r.stderr).toBe(0);
    expect(cancelled()).toEqual([2, 3]);
  });
  it('cancels nothing when the open PRs cannot be listed', () => {
    expect(sweep({ FAIL_PULLS: '1' }).status).toBe(2);
    expect(cancelled()).toEqual([]);
  });
  it('cancels nothing on an empty open-PR list', () => {
    writeFileSync(path.join(dir, 'pulls.json'), '[]');
    expect(sweep().status).toBe(2);
    expect(cancelled()).toEqual([]);
  });
});

describe('ci-full-pr.yml cancels dead runs when a PR closes', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const wf = yaml.load(
    readFileSync(path.join(ROOT, '.github/workflows/ci-full-pr.yml'), 'utf8')
  ) as any;
  const job = wf.jobs['cancel-dead-runs'];
  it('runs on close only, and only this job can write to Actions for it', () => {
    expect(wf.on.pull_request.types).toContain('closed');
    expect(job.if).toContain("github.event.action == 'closed'");
    expect(wf.permissions).toEqual({ contents: 'read' });
    expect(job.permissions).toEqual({
      actions: 'write',
      contents: 'read',
      'pull-requests': 'read',
    });
  });
  it('checks out the base branch only and runs the sweep', () => {
    expect(job.steps[0].with).toEqual({
      ref: '${{ github.base_ref }}',
      'persist-credentials': false,
    });
    expect(job.steps[1].run).toBe('bash scripts/ci/cancel-dead-runs.sh "$GITHUB_REPOSITORY"');
  });
});
