#!/usr/bin/env node
/**
 * Register 4143: every changed, existing test file is run by a pull-request job, or sits in a folder declared here with
 * its reason; anything else fails the `changes` job.
 *
 * Usage:  node scripts/ci/changed-tests-run.mjs --base <sha>   (no base, as on a dispatch: nothing is "changed")
 * A script of its own because scripts/ci-affected.mjs may import only node: builtins; no dependencies are installed here.
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { classify, integrationPlan, loadWorkspaces, routerProofNeeded } from '../ci-affected.mjs';
import { globToRegExp, loadScope } from './unit-scope.mjs';
import { quarantinedFiles } from './flake-quarantine.mjs';
import { prLaneTests } from './workers-test-lane.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TEST_FILE = /\.(test|spec|e2e)\.[cm]?[jt]sx?$/;

/**
 * Test folders no pull-request job runs, on purpose. A changed file there is named in a warning with its reason; a test
 * anywhere else that no PR job picks up fails the job. Adding a line here needs a reason a reviewer accepts.
 */
export const NOT_ON_A_PR = {
  'tests/builder-e2e/': 'merge queue only (CI-SPEED-2)',
  'tests/tap-targets/': 'merge queue only (CI-SPEED-2)',
  'tests/first-shop-e2e/': 'merge queue only (CI-SPEED-2)',
  'tests/editor-live-e2e/':
    'no CI job; its local stack needs Postgres, which the API Worker no longer has (D1 version pending)',
  'tests/smoke/': 'instapay-ui-mocked in the merge queue, the rest by hand',
  'tests/prelaunch/': 'runs against production on a schedule only',
  'tests/marketing-layout/': 'merge queue only; story-scrub by hand',
  'tests/dahab/': 'hand-run only',
  'tests/jasmine/': 'hand-run only',
  'tests/lamma/': 'hand-run only',
  'tests/qamar/': 'hand-run only',
  'tests/souq/': 'hand-run only',
  'spikes/': 'no CI job runs it',
};

/**
 * Which changed, existing test files does no pull-request job run?
 * @param r classify() of the same files; integration: integrationPlan() of them (both as for a ready, non-draft PR)
 * @returns {{ missed: string[], declared: [string, string][] }}
 */
export function unselectedTests(files, r, integration, root = ROOT, scope = loadScope(root)) {
  const under = (f, dir) => f === dir || f.startsWith(`${dir.replace(/\/$/, '')}/`);
  const inIntegration = f =>
    integration.integration &&
    (integration.paths === 'all'
      ? /^(tests\/integration|apps\/api\/src)\//.test(f)
      : integration.paths.some(p => under(f, p)));
  const runs = f =>
    (r.unit.some(p => under(f, p)) && !scope.excludes.some(g => globToRegExp(g).test(f))) ||
    inIntegration(f) ||
    (under(f, 'apps/status') && r.statusTests) ||
    (under(f, 'apps/accounts') && r.accountsTests) ||
    (under(f, 'packages/repo/workers-test') && r.code) ||
    // api-workerd-smoke: any apps/api path is in scope (scripts/ci/api-smoke-scope.mjs); its PR lane leaves out full-lane-only.txt
    (under(f, 'apps/api/workers-test') && prLaneTests().includes(f.slice('apps/api/'.length))) ||
    (under(f, 'apps/api/workers-do') && r.workers.includes('api')) ||
    (under(f, 'tests/router-proof') && routerProofNeeded([f])) ||
    under(f, 'tests/safari'); // .github/workflows/safari.yml runs on a PR that changes tests/safari/**

  const missed = [];
  const declared = [];
  const quarantined = new Set(quarantinedFiles());
  for (const f of files.filter(Boolean)) {
    if (!TEST_FILE.test(f) || !existsSync(path.join(root, f))) continue;
    if (quarantined.has(f)) {
      declared.push([
        f,
        'quarantined (scripts/ci/flake-quarantine.json): skipped on pull requests',
      ]);
      continue;
    }
    if (runs(f)) continue;
    const dir = Object.keys(NOT_ON_A_PR).find(d => f.startsWith(d));
    if (dir) declared.push([f, NOT_ON_A_PR[dir]]);
    else missed.push(f);
  }
  return { missed, declared };
}

/** unselectedTests() as the `changes` job applies it: warn for a declared folder, throw for anything else. */
export function assertChangedTestsRun(files, r, integration, root = ROOT, scope = loadScope(root)) {
  const { missed, declared } = unselectedTests(files, r, integration, root, scope);
  for (const [f, why] of declared)
    console.error(`::warning file=${f}::this pull request does not run this changed test: ${why}`);
  if (missed.length)
    throw new Error(
      `no pull-request job runs these changed test files: ${missed.join(', ')}. ` +
        'Select them in scripts/ci-affected.mjs, or add the folder to NOT_ON_A_PR (scripts/ci/changed-tests-run.mjs) with a reason.'
    );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf('--base');
  const base = i > -1 ? process.argv[i + 1] : '';
  if (base) {
    const files = execFileSync('git', ['diff', '--name-only', base, 'HEAD'], { encoding: 'utf8' })
      .split('\n')
      .filter(Boolean);
    assertChangedTestsRun(files, classify(files, loadWorkspaces()), integrationPlan(files));
  }
}
