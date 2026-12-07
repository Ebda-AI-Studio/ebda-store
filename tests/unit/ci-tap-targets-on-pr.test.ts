/**
 * TAP-TARGETS-PR-1 (2026-11-30): the storefront tap-target guard (tests/tap-targets, job `tap-targets`) runs on a pull request that
 * changes how a storefront page looks, and only then. Pins the path list, the job condition and the changes-job output.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
// @ts-expect-error plain .mjs script, no types
import { TAP_TARGETS_PATHS, tapTargetsNeeded } from '../../scripts/ci-affected.mjs';

const ROOT = path.resolve(__dirname, '../..');
const ci = parse(fs.readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8'));
const job = ci.jobs['tap-targets'];

describe('tap-targets job', () => {
  it('exists, needs tested-tree + changes, and runs only on a pull request whose diff is on the path list', () => {
    expect(job).toBeTruthy();
    expect(job.needs).toEqual(['tested-tree', 'changes']);
    const cond = String(job.if);
    expect(cond).toContain("github.event_name == 'pull_request'");
    expect(cond).toContain("needs.changes.outputs.tap_targets == 'true'");
    expect(ci.jobs.changes.outputs.tap_targets).toContain('steps.affected.outputs.tap_targets');
  });

  it('runs the Playwright guard and stops its servers by pid, never by pattern', () => {
    const steps: Array<{ run?: string }> = job.steps;
    const all = steps.map(s => s.run ?? '').join('\n');
    expect(all).toContain('playwright test -c playwright.taptargets.config.ts');
    expect(all).toContain('kill "$(cat "$RUNNER_TEMP/$f.pid")"');
  });

  it.each([
    'apps/web/src/templates/dahab/ProductCard.tsx',
    'apps/web/src/app/faq/FAQClient.tsx',
    'apps/web/tailwind.config.js',
    'apps/web/next.config.js',
    'packages/shared/src/foundation/tokens.css',
    'scripts/storedemo/seed.mjs',
    'tests/tap-targets/measure.ts',
    'playwright.taptargets.config.ts',
    '.github/workflows/ci.yml',
  ])('%s triggers it', f => {
    expect(tapTargetsNeeded([f])).toBe(true);
  });

  it.each([
    'apps/api/src/routes/store.routes.ts',
    'apps/admin/src/a.tsx',
    'docs/x.md',
    'apps/marketing/src/a.ts',
  ])('%s does not', f => {
    expect(tapTargetsNeeded([f])).toBe(false);
  });

  it('the list is non-empty and anchored', () => {
    expect(TAP_TARGETS_PATHS.length).toBeGreaterThan(5);
    for (const re of TAP_TARGETS_PATHS) expect(String(re).startsWith('/^')).toBe(true);
  });
});
