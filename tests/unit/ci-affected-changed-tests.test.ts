/**
 * Register 4143: a PR that changed a test under apps/api/src/**\/__tests__/ did not run it. The class: every changed,
 * existing test file must be picked up by a pull-request job, be named in NOT_ON_A_PR with its reason, or fail the plan.
 */
import { afterAll, describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
// @ts-expect-error - plain .mjs script, no type declarations
import { classify, integrationPlan, loadWorkspaces } from '../../scripts/ci-affected.mjs';
import {
  assertChangedTestsRun,
  unselectedTests,
  NOT_ON_A_PR,
  // @ts-expect-error - plain .mjs script, no type declarations
} from '../../scripts/ci/changed-tests-run.mjs';
// @ts-expect-error - plain .mjs script, no type declarations
import { loadScope } from '../../scripts/ci/unit-scope.mjs';

const ROOT = path.resolve(__dirname, '../..');
const workspaces = loadWorkspaces(ROOT);
const scope = loadScope(ROOT);
const tracked: string[] = execFileSync('git', ['ls-files'], {
  cwd: ROOT,
  encoding: 'utf8',
  maxBuffer: 64e6,
})
  .split('\n')
  .filter(f => /\.(test|spec|e2e)\.[cm]?[jt]sx?$/.test(f));

const nothingSelected = { integration: false, paths: [] };
const plan = (files: string[]) =>
  unselectedTests(files, classify(files, workspaces), integrationPlan(files, ROOT), ROOT, scope);

const scratch = mkdtempSync(path.join(tmpdir(), 'changed-tests-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe('a changed test file runs on its pull request', () => {
  it('every test file in the repo is picked up by a PR job or declared', () => {
    expect(tracked.length).toBeGreaterThan(2000);
    expect(tracked.filter(f => plan([f]).missed.length > 0)).toEqual([]);
  });

  it('a colocated API test and an API e2e test are selected for the integration job', () => {
    const api = tracked.find(f => /^apps\/api\/src\/.*__tests__\/.*\.test\.ts$/.test(f))!;
    const e2e = 'tests/e2e/auth.test.ts';
    expect(integrationPlan([api], ROOT).paths).toContain(api);
    expect(integrationPlan([e2e], ROOT).paths).toContain(e2e);
    // a change that runs the whole tier still takes the e2e file with it
    expect(integrationPlan([e2e, 'packages/database/prisma/schema.prisma'], ROOT).paths).toContain(
      e2e
    );
  });

  it('a shared UI test runs when the whole affected suite runs', () => {
    expect(classify(['packages/ui/src/search/highlight.test.ts'], workspaces).unit).toContain(
      'packages/ui/src'
    );
  });

  it('a declared folder is listed with its reason, an unselected test is missed', () => {
    const [dir, why] = Object.entries(NOT_ON_A_PR)[0] as [string, string];
    const declared = tracked.find(f => f.startsWith(dir))!;
    expect(plan([declared]).declared).toEqual([[declared, why]]);
    const api = tracked.find(f => f.startsWith('apps/api/src/'))!;
    expect(
      unselectedTests([api], classify([api], workspaces), nothingSelected, ROOT, scope).missed
    ).toEqual([api]);
  });

  it('the changes job runs the check, with the pull request base', () => {
    const ci = readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8');
    expect(ci).toContain('run: node scripts/ci/changed-tests-run.mjs --base "$BASE_SHA"');
  });

  it('the plan fails and names a changed test in a folder nothing runs', () => {
    const orphan = 'tools/thing/a.test.ts';
    mkdirSync(path.join(scratch, path.dirname(orphan)), { recursive: true });
    writeFileSync(path.join(scratch, orphan), '');
    expect(() =>
      assertChangedTestsRun([orphan], classify([orphan], []), nothingSelected, scratch, {
        excludes: [],
      })
    ).toThrow(orphan);
  });
});
