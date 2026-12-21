/**
 * TAP-TARGETS-PR-1 (2026-11-30): the storefront tap-target guard (tests/tap-targets, job `tap-targets`) runs on a pull request that
 * changes how a storefront page looks, and only then. Pins the path list, the job condition and the changes-job output.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { parse } from 'yaml';
import { partPicker } from '../tap-targets/part';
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

  it('also runs on the nightly schedule, and a red one reaches the failure notice (register row 902)', () => {
    expect(String(job.if)).toContain("|| github.event_name == 'schedule'");
    expect(String(ci.jobs['tap-targets-gate'].if)).toContain("|| github.event_name == 'schedule'");
    expect(ci.jobs['notify-failure'].needs).toContain('tap-targets-gate');
  });

  it('also runs on a merge group (not skipped tree, not a light group), never on a push (register row 902)', () => {
    for (const j of [job, ci.jobs['tap-targets-gate']]) {
      const cond = String(j.if);
      expect(cond).toContain(
        "github.event_name == 'merge_group' && needs.tested-tree.outputs.skip != 'true' && needs.tested-tree.outputs.heavy != 'false'"
      );
      expect(cond).not.toContain("github.event_name == 'push'");
    }
  });

  it('runs the Playwright guard and stops its servers by pid, never by pattern', () => {
    const steps: Array<{ run?: string }> = job.steps;
    const all = steps.map(s => s.run ?? '').join('\n');
    expect(all).toContain('playwright test -c playwright.taptargets.config.ts');
    expect(all).toContain('kill "$(cat "$RUNNER_TEMP/$f.pid")"');
  });

  // TAP-PARTS-1: the case titles come from the REAL suite (`playwright test --list`), the parts from the REAL matrix in ci.yml.
  const listCases = (part?: string): string[] => {
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.TAP_PART;
    if (part) env.TAP_PART = part;
    const out = execFileSync(
      process.execPath,
      [
        path.join(ROOT, 'node_modules/@playwright/test/cli.js'),
        ...['test', '-c', 'playwright.taptargets.config.ts', '--list'],
      ],
      { cwd: ROOT, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
    );
    // the line number is left out: only the title identifies a case
    return [...out.matchAll(/\.e2e\.ts:\d+:\d+ › (.+)$/gm)].map(m => m[1]).sort();
  };
  const matrices = [...String(job.strategy.matrix.part).matchAll(/'(\[[^']*\])'/g)].map(
    m => JSON.parse(m[1]) as string[]
  );

  it('splits only on hosted runners; the Mac keeps one part (one heavy lock)', () => {
    expect(job.strategy.matrix.part).toContain("contains(vars.EBDA_RUNS_ON, 'ubuntu') && (");
    // CI-SPEED-1: a PULL REQUEST runs 2 parts (halved spin-up); the queue and the nightly keep 4; the Mac keeps 1
    expect(job.strategy.matrix.part).toContain("github.event_name == 'pull_request' && '[\"1/2\"");
    expect(matrices.map(m => m.length)).toEqual([2, 4, 1]);
    expect(job.strategy['fail-fast']).toBe(false);
    const run = job.steps.find((s: { run?: string }) => /playwright test/.test(s.run ?? ''));
    expect(run.env.TAP_PART).toBe('${{ matrix.part }}');
  });

  it('every case of the suite is in exactly one part, on hosted runners and on the Mac', () => {
    const all = listCases();
    expect(all.length).toBeGreaterThanOrEqual(42);
    expect(new Set(all).size).toBe(all.length);
    for (const parts of matrices) expect(parts.flatMap(p => listCases(p)).sort()).toEqual(all);
  }, 120_000);

  it.each(['0/4', '5/4', '1', 'x', '1/0'])('TAP_PART=%s throws, it never selects nothing', bad => {
    expect(() => partPicker(bad)).toThrow(/TAP_PART/);
  });

  const gate = ci.jobs['tap-targets-gate'];
  it('one final job keeps the check name and is skipped only when the parts are not needed', () => {
    expect(gate.name).toBe('Storefront tap targets (44 px)');
    expect(gate.needs).toEqual(['tested-tree', 'changes', 'tap-targets']);
    expect(gate.if).toBe(job.if);
    expect(gate.steps[0].env.PARTS).toBe('${{ needs.tap-targets.result }}');
  });

  it.each([
    ['success', 0],
    ['failure', 1],
    ['cancelled', 1],
    ['skipped', 1],
    ['', 1],
  ])('the final job with parts=%s exits %i', (result, code) => {
    const r = spawnSync('bash', ['-e', '-c', gate.steps[0].run], {
      env: { ...process.env, PARTS: result },
    });
    expect(r.status).toBe(code);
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
