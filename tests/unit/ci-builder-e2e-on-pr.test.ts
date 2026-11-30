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
  o: { builder_e2e?: string; skip?: string; heavy?: string; builder?: string }
) {
  const ctx: Record<string, unknown> = {
    'github.event_name': event,
    'needs.tested-tree.result': 'success',
    'needs.changes.outputs.builder_e2e': o.builder_e2e ?? '',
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
  it('the job exists with 2 shards and waits for the PR path detection', () => {
    expect(job).toBeTruthy();
    expect(job.strategy.matrix.shard).toEqual([1, 2]);
    expect(job.needs).toEqual(expect.arrayContaining(['tested-tree', 'changes']));
    expect(job.if).toMatch(/always\(\)/); // `changes` is skipped off-PR; without always() the job would never run in the queue
  });

  it('runs on pull_request when the path filter matched, and is skipped when it did not', () => {
    expect(jobRuns('pull_request', { builder_e2e: 'true' })).toBe(true);
    expect(jobRuns('pull_request', { builder_e2e: 'false' })).toBe(false);
    expect(jobRuns('pull_request', {})).toBe(false);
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

  it('the filter covers the editor, the builder, the templates, shared builder/looks and the suite', () => {
    const must = [
      'apps/admin/src/app/stores/[id]/builder/page.tsx',
      'apps/admin/src/app/stores/[id]/builder/_components/PreviewPane.tsx',
      'apps/admin/src/components/looks/LookPicker.tsx',
      'apps/admin/src/components/ui/Button.tsx',
      'apps/admin/src/components/section-design/FontsCard.tsx',
      'apps/web/src/templates/classic/Hero.tsx',
      'packages/shared/src/builder/sections.ts',
      'packages/shared/src/looks/catalog.ts',
      'packages/ui/src/components/Button.tsx',
      'tests/builder-e2e/builder.e2e.ts',
      'playwright.builder.config.ts',
      '.github/workflows/ci.yml',
    ];
    for (const f of must) expect(builderE2eNeeded([f]), f).toBe(true);
    expect(BUILDER_E2E_PATHS.length).toBeGreaterThan(0);
  });

  it('the filter does not fire for unrelated changes', () => {
    for (const f of [
      'docs/ebda/ci.md',
      'apps/api/src/routes/orders.ts',
      'apps/marketing/src/app/page.tsx',
      'apps/admin/src/app/stores/[id]/orders/page.tsx',
      'README.md',
    ])
      expect(builderE2eNeeded([f]), f).toBe(false);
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
