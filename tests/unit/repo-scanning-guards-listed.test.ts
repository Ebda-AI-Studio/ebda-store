/**
 * REPO-WIDE-GUARDS-2: a unit test that reads the repo from disk (lists directories, globs, `git ls-files`, `git grep`) is not found by
 * `vitest related` from the file that breaks it. Tonight three PRs passed preflight and went red in CI on exactly such guards
 * (storefront-arabic-register, settings-registry, ci-lean-structure). Every repo-scanning unit test therefore says which it is, with
 * ONE line of its own at the start of a line (GUARD-MARKS-1222: no shared file, so two PRs do not collide on it):
 *   - `// @repo-wide-guard`: fast; every code PR runs it (CI and scripts/ci/preflight.sh);
 *   - `// @repo-wide-slow 12.3 s: why`: too slow for every PR; the merge queue runs it.
 * Entries already in tests/repo-wide-guards.txt (and the core set there) and tests/repo-wide-slow.txt still count.
 * A new scanning test with neither fails here, so the choice is made when the test is written, not when it ejects a PR.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error - plain .mjs script, no type declarations
import { inUnitScope, loadScope } from '../../scripts/ci/unit-scope.mjs';
// @ts-expect-error - plain .mjs script, no type declarations
import { markedGuards } from '../../scripts/ci/guard-marks.mjs';

const ROOT = join(__dirname, '../..');
const lines = (p: string) =>
  readFileSync(join(ROOT, p), 'utf8')
    .split('\n')
    .map(l => l.trim())
    .filter(l => l && !l.startsWith('#'));
const marked = markedGuards() as { fast: string[]; slow: string[] };
const fast = [
  ...new Set([
    ...lines('tests/repo-wide-guards.txt').map(l => l.replace(/\s*#.*/, '')),
    ...marked.fast,
  ]),
];
const slowRaw = lines('tests/repo-wide-slow.txt');
const slow = [...new Set([...slowRaw.map(l => l.replace(/\s*#.*/, '')), ...marked.slow])];

/** What makes a test a repo scanner: it lists directories or the git tree (a test that also makes a temp dir can still scan the repo). */
const SCANS =
  /readdirSync|\breaddir\(|globSync|\bglob\(|ls-files|git['",\s]+grep|['"`]grep['"`]|\bwalk\(/;
const SHELL_SCANS = /git ls-files|git grep|grep -[a-zA-Z]*r|\bfind /;
const UNIT_TEST = /\.test\.(ts|tsx|mjs|js)$/;
// the workerd lanes are folders: unanchored, the names also dropped unit tests such as workers-test-split.test.ts
const NOT_UNIT = /^tests\/(integration|e2e)\/|(^|\/)workers-(do|test)\/|^tests\/router-proof\//;

const tracked = (...globs: string[]) =>
  execFileSync('git', ['ls-files', '-z', '--', ...globs], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
    .split('\0')
    .filter(Boolean);

/**
 * A test that scans the repo through a shared helper (`helpers/source-scan.ts` lists the tree for it) has no `readdirSync` of its
 * own, so the pattern above misses it. A helper counts as scanning when its own source matches; a test that imports one is a scanner.
 */
/**
 * Helpers whose pattern match is NOT a scan of the repo's own files, by name, with the reason. A helper that appears and is in neither
 * this list nor a real scanner is a decision to make when it is written: the test below fails on the tests that use it.
 */
const NOT_TREE_SCANNERS: Record<string, string> = {
  'rate-limit-walk': 'walks the express router stack, not files',
  'route-table': 'walks the express router stack, not files',
  'resolve-lazy-routers': 'walks the express router stack, not files',
  'instapay-auto-world': 'reads the migration folder to build a test database',
  'platform-d1-rig': 'reads the migration folder to build a test database',
  'platform-migrations': 'reads the migration folder to build a test database',
};
// `:(glob)` so that `**/` also matches no folder: plain `tests/**/helpers/*` needs one between and skipped tests/helpers/
const scanningHelpers = tracked(':(glob)tests/**/helpers/*.ts', ':(glob)tests/**/helpers/*.mjs')
  .filter(f => SCANS.test(readFileSync(join(ROOT, f), 'utf8')))
  .map(f => f.replace(/^.*\/helpers\//, '').replace(/\.(ts|mjs)$/, ''))
  .filter(h => !(h in NOT_TREE_SCANNERS));
// a static `from '…'`, a dynamic `import('…')` or a `require('…')`: each loads the helper
const importsScanningHelper = (src: string) =>
  scanningHelpers.some(h =>
    new RegExp(
      `(?:from\\s+|import\\s*\\(\\s*|require\\s*\\(\\s*)['"][^'"]*helpers/${h}(\\.m?[jt]s)?['"]`
    ).test(src)
  );

/**
 * A test can also scan through a module it imports, or a script it runs, outside a helpers folder: env-docs-parity reads all code for
 * setting names through scripts/ci/env-docs-check.mjs, was green on its PR without running and ejected it from the merge queue. So the
 * imports and named scripts of a test are followed through the tooling folders (product source is found by the related run).
 */
const TOOLING = /^(scripts|ops|tests|\.github)\//;
const SPEC = /(?:from\s+|import\s*\(\s*|require\s*\(\s*|^\s*import\s+)['"](\.{1,2}\/[^'"]+)['"]/gm;
const NAMED = /(?:scripts|ops|\.github)\/[A-Za-z0-9_./-]+\.(?:mjs|cjs|js|ts|sh)/g;
/** A test can build a script's path in pieces (`'../../scripts/ci/' + file`): a bare file name is tried in the script folders. */
const BARE = /['"]([\w.-]+\.(?:mjs|sh))['"]/g;
const EXTENSIONS = ['', '.ts', '.tsx', '.mjs', '.js', '.cjs', '/index.ts', '/index.mjs'];
const allTracked = new Set(tracked());

/** The tooling modules a source imports; for a test, also the scripts it names (`'scripts', 'ci', 'x.mjs'` counts too). */
function refs(file: string, src: string, isTest: boolean): string[] {
  const imported = [...src.matchAll(SPEC)].map(m => {
    const base = posix.join(posix.dirname(file), m[1]!);
    return EXTENSIONS.map(e => base + e).find(p => allTracked.has(p));
  });
  const named = isTest ? [...src.replace(/['"],\s*['"]/g, '/').matchAll(NAMED)].map(m => m[0]) : [];
  const bare = isTest
    ? [...src.matchAll(BARE)].flatMap(m => [`scripts/ci/${m[1]}`, `scripts/${m[1]}`])
    : [];
  return [...imported, ...named, ...bare].filter(
    (f): f is string =>
      !!f &&
      allTracked.has(f) &&
      TOOLING.test(f) &&
      !UNIT_TEST.test(f) &&
      !(/\/helpers\//.test(f) && posix.basename(f).replace(/\.(ts|mjs)$/, '') in NOT_TREE_SCANNERS)
  );
}

function reachesScanner(test: string, src: string): boolean {
  const seen = new Set<string>();
  const queue = refs(test, src, true);
  for (let f = queue.pop(); f; f = queue.pop()) {
    if (seen.has(f)) continue;
    seen.add(f);
    const body = readFileSync(join(ROOT, f), 'utf8');
    const shell = f.endsWith('.sh');
    if ((shell ? SHELL_SCANS : SCANS).test(body)) return true;
    if (!shell) queue.push(...refs(f, body, false));
  }
  return false;
}

const scanners = tracked('*.test.ts', '*.test.tsx', '*.test.mjs')
  .filter(f => UNIT_TEST.test(f) && !NOT_UNIT.test(f) && inUnitScope(f, loadScope()))
  .filter(f => {
    const src = readFileSync(join(ROOT, f), 'utf8');
    return SCANS.test(src) || importsScanningHelper(src) || reachesScanner(f, src);
  });

describe('every repo-scanning unit test is in the fast list or the slow list', () => {
  it('counts a scanner that has only its own marker (GUARD-MARKS-1222)', () => {
    expect(scanners).toContain('tests/unit/guard-marks.test.ts');
    expect(marked.fast).toContain('tests/unit/guard-marks.test.ts');
  });

  it('finds the scanners it is meant to (the three that went red tonight)', () => {
    for (const f of [
      'tests/unit/storefront-arabic-register.test.ts',
      'tests/unit/settings-registry.test.ts',
      'tests/unit/ci-lean-structure.test.ts',
    ])
      expect(scanners, f).toContain(f);
  });

  it('finds the scanners that only reach the tree through a helper', () => {
    for (const f of [
      'tests/unit/no-rls-bypass-in-runtime.test.ts',
      'tests/unit/no-session-level-gucs.test.ts',
      'tests/unit/no-bare-void-service-call.test.ts',
    ])
      expect(scanners, f).toContain(f);
  });

  it('finds a scanner that uses a helper in tests/helpers/ (the folder the first pathspec skipped)', () => {
    expect(scanningHelpers).toContain('raw-product-sql-scan');
    expect(scanners).toContain('tests/unit/b2b-raw-product-sql-visibility.test.ts');
  });

  it('a test that loads a scanning helper with a dynamic import or require counts too', () => {
    expect(importsScanningHelper("const s = await import('./helpers/source-scan');")).toBe(true);
    expect(importsScanningHelper("const s = require('../helpers/raw-product-sql-scan.ts');")).toBe(
      true
    );
    expect(importsScanningHelper("import { x } from './helpers/rate-limit-walk';")).toBe(false);
  });

  it('finds a scanner that reaches the tree through a script it imports or runs', () => {
    for (const f of [
      'tests/unit/env-docs-parity.test.ts',
      'tests/unit/clear-on-empty-gate.test.ts',
      'tests/unit/ops/host-lock.test.ts',
      'tests/unit/review-provenance-ci.test.ts',
      'tests/unit/workers-test-lane.test.ts',
      'tests/unit/workers-test-split.test.ts',
    ])
      expect(scanners, f).toContain(f);
  });

  it('every exempt helper still exists, once (a renamed or duplicated helper cannot keep a stale exemption)', () => {
    for (const h of Object.keys(NOT_TREE_SCANNERS)) {
      const f = tracked(`:(glob)tests/**/helpers/${h}.ts`);
      expect(f, h).toHaveLength(1);
    }
  });

  it('none is without a marker or an entry', () => {
    const listed = new Set([...fast, ...slow]);
    const missing = scanners.filter(f => !listed.has(f));
    expect(
      missing,
      `give each its own line "// @repo-wide-guard" (fast, seconds) or "// @repo-wide-slow <seconds> s: why":\n${missing.join('\n')}`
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
