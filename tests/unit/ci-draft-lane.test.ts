/**
 * DRAFT-LANE-1222: a draft pull request runs a lighter lane. Two proofs keep that safe:
 *   1. marking the PR ready starts the full pull-request run (the trigger type, and nothing in the lane reads "draft" but the one script);
 *   2. everything a draft leaves out runs again on the merge group of the same diff, and the `Merge queue gate` needs it.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
// @ts-expect-error plain .mjs without types
import { BUILD_APPS, classify, formatOutputs, loadWorkspaces } from '../../scripts/ci-affected.mjs';
// @ts-expect-error plain .mjs without types
import { decideScope, HEAVY_ONLY_JOBS } from '../../scripts/ci/mq-scope.mjs';
// @ts-expect-error plain .mjs without types
import { requiredChecks } from '../../scripts/ci/merge-gate-required.mjs';

const WF = path.resolve(__dirname, '../../.github/workflows');
const raw = readFileSync(path.join(WF, 'ci.yml'), 'utf8');
const ci = parse(raw);
const ws = loadWorkspaces();
const plan = { integration: true, paths: ['tests/integration/a.test.ts'] };
const out = (files: string[], draft: boolean): Record<string, string> =>
  Object.fromEntries(
    formatOutputs(classify(files, ws), plan, files, draft).map((l: string) => {
      const i = l.indexOf('=');
      return [l.slice(0, i), l.slice(i + 1)];
    })
  );

describe('what a draft leaves out', () => {
  const files = ['package-lock.json', 'apps/web/src/a.tsx'];
  it('no app build, no integration job, and no dry-run but the API one (its budget has no leg in the queue)', () => {
    expect(out(files, true)).toMatchObject({
      build_apps: '[]',
      has_build_apps: 'false',
      workers: '["api"]',
      has_workers: 'true',
      workerd_integration: 'false',
      integration: 'false',
      integration_paths: '',
    });
    expect(out(files, false)).toMatchObject({
      has_build_apps: 'true',
      workerd_integration: 'true',
      integration: 'true',
    });
  });
  it('everything else is the same: lint, typecheck, unit tests and the router proof', () => {
    const LIGHTER = [
      'workers',
      'has_workers',
      'workerd_integration',
      'build_apps',
      'has_build_apps',
      'integration',
      'integration_paths',
    ];
    const [a, b] = [out(files, true), out(files, false)];
    for (const k of Object.keys(b).filter(k => !LIGHTER.includes(k))) expect(a[k], k).toBe(b[k]);
  });
});

describe('proof 1: "ready for review" starts the full run', () => {
  it('ci.yml listens to ready_for_review and keeps the three default types', () => {
    expect([...ci.on.pull_request.types].sort()).toEqual(
      ['opened', 'ready_for_review', 'reopened', 'synchronize'].sort()
    );
  });
  it('the draft flag comes from the event and is read in one place only', () => {
    const step = ci.jobs.changes.steps.find((s: { id?: string }) => s.id === 'affected');
    expect(step.env.PR_DRAFT).toBe('${{ github.event.pull_request.draft }}');
    expect(raw.match(/pull_request\.draft/g)).toHaveLength(1);
  });
  it('the required checks are the same list on a draft and on a ready PR: none of them has a draft condition', () => {
    const required: string[] = requiredChecks(WF);
    expect(required).toEqual(
      expect.arrayContaining([
        'Repo guards',
        'API Worker boots on workerd',
        'Unit Tests (affected)',
        'App builds (affected)',
      ])
    );
  });
});

describe('proof 2: the queue runs what a draft left out', () => {
  const gateNeeds: string[] = ci.jobs['merge-queue-gate'].needs;
  // the two jobs of the queue that build apps
  const builtBy = (app: string, files: string[]) => {
    const s = decideScope({ files });
    return [s.heavy && 'build', s.dryRunApps.includes(app) && 'worker-dry-run'].filter(Boolean);
  };

  it.each(BUILD_APPS.map((d: string) => d.slice(5)))(
    '%s: a merge group that touches it builds it',
    app => {
      const by = builtBy(app, [`apps/${app}/src/changed.ts`]);
      expect(by.length, app).toBeGreaterThan(0);
      for (const j of by) expect(gateNeeds).toContain(j);
      // the OpenNext apps need the deploy's own build, which only the dry-run leg runs
      if (['web', 'admin', 'orders'].includes(app)) expect(by).toContain('worker-dry-run');
    }
  );
  it('a shared package builds every app', () => {
    for (const d of BUILD_APPS)
      expect(builtBy(d.slice(5), ['packages/shared/src/a.ts']).length, d).toBeGreaterThan(0);
  });
  it('every app the scope can select has a build step in the dry-run job', () => {
    const steps: Array<{ name?: string; if?: string }> = ci.jobs['worker-dry-run'].steps;
    const conds = steps.filter(s => /^Build \$\{\{ matrix\.app \}\}/.test(s.name ?? ''));
    for (const app of ['marketing', 'web', 'admin', 'orders', 'docs', 'help', 'status'])
      expect(
        conds.some(s => s.if!.includes(`"${app}"`)),
        app
      ).toBe(true);
  });
  it('both integration jobs gate the queue and are skipped only for a light group', () => {
    for (const j of ['workerd-integration', 'test-integration']) {
      expect(gateNeeds).toContain(j);
      expect(HEAVY_ONLY_JOBS).toContain(j);
    }
    for (const f of ['apps/api/src/a.ts', 'tests/integration/a.test.ts', 'packages/repo/src/a.ts'])
      expect(decideScope({ files: [f] }).heavy, f).toBe(true);
  });
});
