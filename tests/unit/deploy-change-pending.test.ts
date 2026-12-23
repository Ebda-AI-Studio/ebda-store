/**
 * Retro 2026-12-22 item 2: a PR waiting for the `deploy-change` label is PENDING, not a failed run (82 failed runs in 5.5 days were this).
 * Pinned here: the job stays green while waiting, the wait is posted as a commit status the merge gate waits on, and writing that status
 * fails closed (a missing label can never read as green).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import yaml from 'js-yaml';

const root = path.resolve(__dirname, '..', '..');
const wf = readFileSync(path.join(root, '.github/workflows/deploy-change-label.yml'), 'utf8');
const script = readFileSync(path.join(root, 'scripts/ci/deploy-change-label.mjs'), 'utf8');

describe('deploy-change label: waiting is pending, not red', () => {
  it('the check step asks for pending-status mode', () => {
    expect(wf).toMatch(
      /deploy-change-label\.mjs --base "\$BASE_SHA" --labels "\$LABELS" --pending-status/
    );
  });
  it('only the status job may write, and it checks out and runs nothing from the PR', () => {
    // with `statuses: write` the PR's own script could post a `controller/review` success and approve itself
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const doc = yaml.load(wf) as any;
    expect(doc.permissions).toEqual({ contents: 'read' });
    expect(doc.jobs['deploy-label'].permissions).toBeUndefined();
    const post = doc.jobs['label-status'];
    expect(post.permissions).toEqual({ statuses: 'write' });
    expect(post.needs).toEqual(['deploy-label']);
    expect(post.steps).toHaveLength(1);
    expect(post.steps[0].uses).toBeUndefined();
    expect(post.steps[0].run).not.toMatch(/\$\{\{|node |npm |npx |scripts\//);
    expect(post.steps[0].run).toMatch(/case "\$STATE" in success\|pending\) ;; \*\).*exit 1/);
  });
  it('the script reports pending (exit 0) only in that mode and still exits 1 without it', () => {
    expect(script).toMatch(/argv\.includes\('--pending-status'\)/);
    expect(script).toMatch(/writeOutput\('state', 'pending'\)/);
    expect(script).toMatch(/writeOutput\('state', 'success'\)/);
    expect(script).toMatch(/return 1;/);
  });
  it('the status step fails closed: no state, or a failed write, is a red job', () => {
    const step = wf.split('Post the deploy-change label status')[1] ?? '';
    expect(step).toMatch(/set -euo pipefail/);
    // an empty state fails the check job itself, so skipping the status job (its `if`) can never hide it
    expect(wf).toMatch(/run: '\[ -n "\$STATE" \] \|\| \{ echo "::error::[^"]*"; exit 1; \}'/);
    expect(step).toMatch(/if: needs\.deploy-label\.outputs\.state != ''/);
    expect(step).toMatch(/context="deploy-change label"/);
    expect(step).not.toMatch(/continue-on-error|\|\| true/);
  });
});
