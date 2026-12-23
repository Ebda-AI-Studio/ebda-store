import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Register row 1095 [D07-032]: Umbra is retired (Ahmad 2026-11-14) and Ebda CI runs on GitHub-hosted runners. Nothing under .github may name
// Umbra or fall back to the Mac runner (`ebda-mac`): not a runs-on, not a service-image condition, not a comment that sends the next reader looking.
const walk = (d: string): string[] =>
  readdirSync(d).flatMap(n => {
    const p = join(d, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
const files = walk('.github').filter(f => /\.(ya?ml|mjs|json|sh)$/.test(f));

describe('.github carries no Umbra and no Mac-runner fallback (row 1095)', () => {
  it('there are workflow files to check', () => {
    expect(files.length).toBeGreaterThan(20);
  });
  it('no file under .github mentions umbra', () => {
    expect(files.filter(f => readFileSync(f, 'utf8').toLowerCase().includes('umbra'))).toEqual([]);
  });
  it('ebda-mac appears only as the service-image switch of ci.yml (containers cannot run on a Mac runner), never in a runs-on', () => {
    const mac = files.flatMap(f =>
      readFileSync(f, 'utf8')
        .split('\n')
        .filter(l => l.includes('ebda-mac'))
        .map(l => `${f}: ${l.trim()}`)
    );
    expect(
      mac.filter(
        l =>
          !/^\.github\/workflows\/ci\.yml: image: \$\{\{ !contains\(vars\.EBDA_RUNS_ON, 'ebda-mac'\)/.test(
            l
          )
      )
    ).toEqual([]);
    expect(mac.some(l => /runs-on/.test(l))).toBe(false);
  });
});

// Row 1101 [D07-014]: npm + actions + docker are covered by Dependabot (weekly, grouped, majors by hand). Patch auto-merge is NOT a setting:
// every Dependabot PR merges through ops/merge-gate.sh (constitution rule 5), so no workflow may enable auto-merge for it.
describe('Dependabot coverage (row 1101)', () => {
  const dep = readFileSync('.github/dependabot.yml', 'utf8');
  it('covers github-actions, npm and docker weekly', () => {
    for (const eco of ['github-actions', 'npm', 'docker'])
      expect(dep).toContain(`package-ecosystem: '${eco}'`);
    expect((dep.match(/interval: 'weekly'/g) ?? []).length).toBeGreaterThanOrEqual(3);
  });
  it('no workflow turns on auto-merge for Dependabot (the gate merges)', () => {
    const hits = files
      .filter(f => f.includes('workflows'))
      .filter(f =>
        /gh pr merge[^\n]*--auto|enableAutoMerge|dependabot\/fetch-metadata/.test(
          readFileSync(f, 'utf8')
        )
      );
    expect(hits).toEqual([]);
  });
});
