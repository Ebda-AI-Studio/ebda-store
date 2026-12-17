/**
 * REPO-WIDE-GUARDS-2: a unit test that reads the repo from disk (lists directories, globs, `git ls-files`, `git grep`) is not found by
 * `vitest related` from the file that breaks it. Tonight three PRs passed preflight and went red in CI on exactly such guards
 * (storefront-arabic-register, settings-registry, ci-lean-structure). Every repo-scanning unit test is therefore in ONE of two lists:
 *   - tests/repo-wide-guards.txt: fast; every PR runs it (CI and scripts/ci/preflight.sh);
 *   - tests/repo-wide-slow.txt: too slow for every PR, with the measured time as the reason (`path  # 12.3 s: why`); the merge queue runs it.
 * A new scanning test in neither list fails here, so the choice is made when the test is written, not when it ejects a PR.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error - plain .mjs script, no type declarations
import { inUnitScope, loadScope } from '../../scripts/ci/unit-scope.mjs';

const ROOT = join(__dirname, '../..');
const lines = (p: string) =>
  readFileSync(join(ROOT, p), 'utf8')
    .split('\n')
    .map(l => l.trim())
    .filter(l => l && !l.startsWith('#'));
const fast = lines('tests/repo-wide-guards.txt').map(l => l.replace(/\s*#.*/, ''));
const slowRaw = lines('tests/repo-wide-slow.txt');
const slow = slowRaw.map(l => l.replace(/\s*#.*/, ''));

/** What makes a test a repo scanner: it lists directories or the git tree (a test that also makes a temp dir can still scan the repo). */
const SCANS = /readdirSync|globSync|\bglob\(|ls-files|git['",\s]+grep|['"`]grep['"`]|\bwalk\(/;
const UNIT_TEST = /\.test\.(ts|tsx|mjs|js)$/;
const NOT_UNIT = /^tests\/(integration|e2e)\/|workers-do|workers-test|^tests\/router-proof\//;

const scanners = execFileSync(
  'git',
  ['ls-files', '-z', '--', '*.test.ts', '*.test.tsx', '*.test.mjs'],
  {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  }
)
  .split('\0')
  .filter(f => f && UNIT_TEST.test(f) && !NOT_UNIT.test(f) && inUnitScope(f, loadScope()))
  .filter(f => {
    const src = readFileSync(join(ROOT, f), 'utf8');
    return SCANS.test(src);
  });

describe('every repo-scanning unit test is in the fast list or the slow list', () => {
  it('finds the scanners it is meant to (the three that went red tonight)', () => {
    for (const f of [
      'tests/unit/storefront-arabic-register.test.ts',
      'tests/unit/settings-registry.test.ts',
      'tests/unit/ci-lean-structure.test.ts',
    ])
      expect(scanners, f).toContain(f);
  });

  it('none is in neither list', () => {
    const listed = new Set([...fast, ...slow]);
    const missing = scanners.filter(f => !listed.has(f));
    expect(
      missing,
      `add each to tests/repo-wide-guards.txt (fast, seconds) or to tests/repo-wide-slow.txt ("path  # <seconds> s: why"):\n${missing.join('\n')}`
    ).toEqual([]);
  });

  it('no test is in both lists, and every entry exists', () => {
    expect(fast.filter(f => slow.includes(f))).toEqual([]);
    for (const f of [...fast, ...slow]) expect(existsSync(join(ROOT, f)), f).toBe(true);
  });

  it('every slow entry says why (the measured time)', () => {
    for (const l of slowRaw) expect(l, l).toMatch(/#\s*[\d.]+\s*s\b/);
  });
});
