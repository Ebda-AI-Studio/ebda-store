/**
 * BUILDER-E2E-PR-1 (2026-11-30): Builder E2E must run on a pull request that touches the editor, and in the merge queue.
 * Incident: #1199, #1203 and #1197 changed the admin visual editor, had green PR CI, then broke this suite in the queue and
 * ejected themselves (and restarted every PR stacked behind). This pins the three legs: the PR trigger, the path list, the queue run.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
// @ts-expect-error plain .mjs script, no types
import { BUILDER_E2E_PATHS, builderE2eNeeded } from '../../scripts/ci-affected.mjs';
// @ts-expect-error plain .mjs script, no types
import { verdict } from '../../scripts/ci/merge-queue-gate.mjs';

const ROOT = path.resolve(__dirname, '../..');
const ci = parse(fs.readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8'));
const job = ci.jobs['builder-e2e'];
const cond: string = String(job.if);

/** Evaluate the job's `if:` for an event, with the given outputs (tiny evaluator for exactly the operators the condition uses). */
function jobRuns(
  event: string,
  o: {
    builder_e2e?: string;
    router_proof?: string;
    skip?: string;
    heavy?: string;
    builder?: string;
  }
) {
  const ctx: Record<string, unknown> = {
    'github.event_name': event,
    'needs.tested-tree.result': 'success',
    'needs.changes.outputs.builder_e2e': o.builder_e2e ?? '',
    'needs.changes.outputs.router_proof': o.router_proof ?? '',
    'needs.tested-tree.outputs.skip': o.skip ?? 'false',
    'needs.tested-tree.outputs.heavy': o.heavy ?? 'true',
    'needs.tested-tree.outputs.builder': o.builder ?? 'true',
  };
  let expr = cond
    .replace(/always\(\)/g, 'true')
    .replace(/!cancelled\(\)/g, 'true')
    .replace(/\b(github|needs)\.[A-Za-z0-9.\-_]+/g, m => JSON.stringify(ctx[m] ?? ''))
    .replace(/==/g, '===')
    .replace(/!=/g, '!==');
  // eslint-disable-next-line no-new-func
  return Boolean(new Function(`return (${expr});`)());
}

describe('Builder E2E on pull requests (BUILDER-E2E-PR-1)', () => {
  it('the job exists with 4 shards (CI-SPEED-1) and waits for the PR path detection', () => {
    expect(job).toBeTruthy();
    expect(job.strategy.matrix.shard).toEqual([1, 2, 3, 4]);
    expect(job.name).toContain('shard {0}/4');
    expect(JSON.stringify(job.steps)).toContain('--shard=${{ matrix.shard }}/4');
    expect(job.needs).toEqual(expect.arrayContaining(['tested-tree', 'changes']));
    expect(job.if).toMatch(/always\(\)/); // `changes` is skipped off-PR; without always() the job would never run in the queue
  });

  // CI-SPEED-2 (D06-005, Ahmad CANON-NOW-1221): the builder suite is a merge_group / main / dispatch job. A pull request never runs it, whatever its
  // diff; the one exception is the router-proof host (that job runs ONLY the router proof on a PR, the suite step below is skipped).
  it('does not run the builder suite on pull_request, even when the path filter matched', () => {
    expect(jobRuns('pull_request', { builder_e2e: 'true' })).toBe(false);
    expect(jobRuns('pull_request', { builder_e2e: 'false' })).toBe(false);
    expect(jobRuns('pull_request', {})).toBe(false);
    expect(jobRuns('pull_request', { router_proof: 'true' })).toBe(true); // the router-proof host only, see the suite step's own if
    const suite = job.steps.find((s: { run?: string }) =>
      /playwright\.builder\.config/.test(s.run ?? '')
    );
    expect(suite.if).toBe("github.event_name != 'pull_request'");
    expect(String(job.if)).not.toContain('needs.changes.outputs.builder_e2e');
  });

  it('the required checks of the queue ruleset are not this job, so a skipped run on a PR blocks nothing', () => {
    // ruleset ebda-store-merge-queue requires only these three names; none is a builder shard (checked live with gh api rulesets, 2026-12-21)
    const required = ['Repo guards', 'API Worker boots on workerd', 'Merge queue gate'];
    expect(required).not.toContain(job.name);
    expect(ci.jobs['merge-queue-gate'].name).toBe('Merge queue gate');
  });

  it('still runs in the merge queue and on main, and keeps its scope skips', () => {
    expect(jobRuns('merge_group', {})).toBe(true);
    expect(jobRuns('push', {})).toBe(true);
    expect(jobRuns('merge_group', { builder: 'false' })).toBe(false);
    expect(jobRuns('merge_group', { heavy: 'false' })).toBe(false);
    expect(jobRuns('merge_group', { skip: 'true' })).toBe(false);
  });

  it('the workflow triggers on pull_request and merge_group, and the gate depends on the job', () => {
    expect(Object.keys(ci.on)).toEqual(expect.arrayContaining(['pull_request', 'merge_group']));
    expect(ci.jobs['merge-queue-gate'].needs).toContain('builder-e2e');
  });

  // One sample per path group: deleting a group from BUILDER_E2E_PATHS leaves its sample unmatched and fails here.
  const SAMPLES: Record<string, string[]> = {
    'admin builder + page-builder': [
      'apps/admin/src/app/stores/[id]/builder/page.tsx',
      'apps/admin/src/app/stores/[id]/builder/_components/PreviewPane.tsx',
      'apps/admin/src/app/stores/[id]/page-builder/page.tsx',
    ],
    'admin looks / ui / section-design': [
      'apps/admin/src/components/looks/LookPicker.tsx',
      'apps/admin/src/components/ui/Button.tsx',
      'apps/admin/src/components/section-design/FontsCard.tsx',
    ],
    'admin i18n messages': [
      'apps/admin/src/i18n/messages/en.json',
      'apps/admin/src/i18n/messages/ar.json',
    ],
    'admin middleware, layout, providers': [
      'apps/admin/src/middleware.ts',
      'apps/admin/src/app/layout.tsx',
      'apps/admin/src/contexts/NotificationContext.tsx',
      'apps/admin/src/components/AdminLayout.tsx',
    ],
    'admin config': ['apps/admin/next.config.ts', 'apps/admin/package.json'],
    'storefront templates': ['apps/web/src/templates/dahab/Hero.tsx'],
    'shared builder/looks': [
      'packages/shared/src/builder/sections.ts',
      'packages/shared/src/looks/catalog.ts',
    ],
    'shared outside builder/looks': [
      'packages/shared/src/design.ts',
      'packages/shared/src/index.ts',
    ],
    'app build config (CI-AFFECTED-BUILD-CONFIG-1: #1279 got E2E skipping)': [
      'apps/web/next.config.js',
      'apps/web/open-next.config.ts',
      'apps/web/wrangler.jsonc',
      'apps/web/tsconfig.json',
      'apps/admin/next.config.mjs',
    ],
    'ui package': ['packages/ui/src/components/Button.tsx'],
    'database package (built by the job)': ['packages/database/prisma/schema.prisma'],
    'root manifests': ['package.json', 'package-lock.json', 'tsconfig.base.json'],
    'suite + playwright config': [
      'tests/builder-e2e/builder.e2e.ts',
      'playwright.builder.config.ts',
    ],
    'chromium installer + the selector script': [
      'scripts/ci/install-chromium.sh',
      'scripts/ci-affected.mjs',
    ],
    'the workflow': ['.github/workflows/ci.yml'],
  };

  it.each(Object.entries(SAMPLES))('the filter covers: %s', (_group, files) => {
    for (const f of files) expect(builderE2eNeeded([f]), f).toBe(true);
  });

  it('every path group in the list has a sample (a new or deleted group cannot slip by)', () => {
    const all = Object.values(SAMPLES).flat();
    for (const re of BUILDER_E2E_PATHS)
      expect(
        all.some(f => re.test(f)),
        String(re)
      ).toBe(true);
  });

  it('the filter does not fire for unrelated changes', () => {
    for (const f of [
      'docs/ebda/ci.md',
      'apps/api/src/routes/orders.ts',
      'apps/api/src/routes/builder.ts',
      'apps/marketing/src/app/page.tsx',
      'apps/orders/src/app/page.tsx',
      'README.md',
    ])
      expect(builderE2eNeeded([f]), f).toBe(false);
  });

  it('a red run keeps the trace and screenshot for a few days, and the job holds no secret they could show', () => {
    const upload = job.steps.find((s: { uses?: string }) =>
      s.uses?.startsWith('actions/upload-artifact@')
    );
    expect(upload?.if).toBe('failure()');
    expect(upload.with.path).toBe('test-results/');
    expect(upload.with['retention-days']).toBeLessThanOrEqual(7);
    expect(JSON.stringify(job)).not.toMatch(/secrets\./);
  });

  it('the job output is wired from ci-affected into the `changes` job', () => {
    expect(ci.jobs.changes.outputs.builder_e2e).toContain('steps.affected.outputs.builder_e2e');
  });

  it('a failed or cancelled Builder E2E makes a pull request red; a skipped one does not', () => {
    const run = (r: string) => verdict('pull_request', { 'builder-e2e': { result: r } }).ok;
    expect(run('failure')).toBe(false);
    expect(run('cancelled')).toBe(false);
    expect(run('skipped')).toBe(true);
    expect(run('success')).toBe(true);
    // and the gate's own steps really execute the verdict on a PR whose builder run failed
    const steps = ci.jobs['merge-queue-gate'].steps;
    const verdictStep = steps.find((s: { name?: string }) => s.name === 'Verdict');
    expect(verdictStep.run).toContain('node scripts/ci/merge-queue-gate.mjs');
    expect(verdictStep.run).toMatch(/needs\.builder-e2e\.result/);
  });
});
