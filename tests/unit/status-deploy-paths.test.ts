/**
 * The status Worker copies what scripts/ci/deploy-plan.mjs decides from (that script is not in its bundle).
 * This fails when one side changes without the other.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  NO_VERSION_YET,
  RULES_NOT_COPIED,
  touchesApp,
  WATCHED_APPS,
} from '../../apps/status/src/deploy-paths';
// @ts-expect-error -- a plain .mjs script without types
import { HEALTH } from '../../scripts/ci/deploy-live.mjs';
// @ts-expect-error -- a plain .mjs script without types
import { planDeploy, triggerPaths } from '../../scripts/ci/deploy-plan.mjs';

const WORKFLOWS = path.resolve(__dirname, '../../.github/workflows');

/** One file for every rule, on both sides of it. */
const samples = (paths: readonly string[]) => [
  ...paths.map(p => p.replaceAll('**', 'a/b.ts').replaceAll('*', 'x.mjs')),
  ...paths.map(p => `other/${p.replaceAll('**', 'a.ts').replaceAll('*', 'x.mjs')}`),
  'scripts/ci/deploy-guard.mjs',
  'scripts/ci/workerd-smoke.mjs',
  '.github/workflows/ci.yml',
  'docs/readme.md',
];

describe('the copy of the deploy rules in apps/status', () => {
  it('names every app that has a deploy workflow, compared or not', () => {
    const apps = readdirSync(WORKFLOWS)
      .map(f => /^cf-(.+)-deploy\.yml$/.exec(f)?.[1])
      .filter(Boolean)
      .sort();
    expect([...Object.keys(WATCHED_APPS), ...RULES_NOT_COPIED, ...NO_VERSION_YET].sort()).toEqual(
      apps
    );
  });

  // A new way to skip a file would pass the samples below when none of them is such a file: read the rules themselves.
  it('copies every rule by which deploy-plan.mjs skips a file', () => {
    const source = readFileSync(
      path.resolve(__dirname, '../../scripts/ci/deploy-plan.mjs'),
      'utf8'
    );
    const notInputs = /const NOT_BUNDLE_INPUTS = .*;/.exec(source)?.[0];
    const copy = readFileSync(
      path.resolve(__dirname, '../../apps/status/src/deploy-paths.ts'),
      'utf8'
    );
    expect(notInputs).toBeDefined();
    expect(copy).toContain(notInputs);
    const planner = source.slice(
      source.indexOf('export function planDeploy'),
      source.indexOf('if (hit.length > 0)')
    );
    expect(
      planner
        .split('\n')
        .filter(l => /\bcontinue;|=== LOCK/.test(l))
        .map(l => l.trim())
    ).toEqual([
      "if (f.startsWith('.github/')) continue;",
      'if (NOT_BUNDLE_INPUTS.some(r => r.test(f))) continue;',
      'if (!res.some(r => r.test(f))) continue;',
      'if (f === LOCK) lockChanged = true;',
    ]);
  });

  for (const [app, rules] of Object.entries(WATCHED_APPS)) {
    it(`${app}: the same paths, address and verdict per file as deploy-plan.mjs`, () => {
      const yml = readFileSync(path.join(WORKFLOWS, `cf-${app}-deploy.yml`), 'utf8');
      expect(rules!.paths).toEqual(triggerPaths(yml));
      expect(rules!.health).toBe((HEALTH as Record<string, string>)[app]);
      for (const file of samples(rules!.paths)) {
        if (file === 'package-lock.json') continue; // left to the GitHub check: it reads both lockfiles
        expect([file, touchesApp(rules!.paths, [file])]).toEqual([
          file,
          planDeploy({ paths: rules!.paths, files: [file] }).deploy,
        ]);
      }
    });
  }
});

// Without it both watches ask GitHub about no repository and can only say they cannot.
it('the status deploy tells the Worker which repository to ask about', () => {
  expect(readFileSync(path.join(WORKFLOWS, 'cf-status-deploy.yml'), 'utf8')).toContain(
    'run: npx wrangler deploy --var "GITHUB_REPOSITORY:$GITHUB_REPOSITORY"\n'
  );
});
