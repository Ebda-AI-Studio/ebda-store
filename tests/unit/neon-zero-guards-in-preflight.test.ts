/**
 * The NEON-ZERO ratchet guards walk the repo, so no related run selects them, and preflight.sh runs only tests/repo-wide-guards.txt
 * plus the related tests: #1539 went red on CI because no-prisma-in-routes and decommission-guards were not on that list.
 * This test finds every test that guards the NEON-ZERO ratchets (it names NEON-ZERO and a ratchet, or reads the residue ratchet
 * file or script) and fails when one is missing from the list, so the next one cannot be forgotten.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { listedRepoWideGuards } from '../../scripts/ci/pr-unit-select.mjs';
// @ts-expect-error - plain .mjs script, no type declarations
import { markedGuards } from '../../scripts/ci/guard-marks.mjs';

const ROOT = join(__dirname, '../..');

/** Every tracked test file of a unit-scope folder (git's own list: any depth, `tests/`, `packages/*`, `apps/*`; no walk of node_modules). */
function allTestFiles(): string[] {
  return execFileSync('git', ['ls-files', '-z', '--', '*.test.ts', '*.test.tsx', '*.test.mjs'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
    .split('\0')
    .filter(f => f && !/^tests\/(integration|e2e)\/|workers-do|workers-test/.test(f));
}

/** Tests that guard a NEON-ZERO ratchet: they say so, or they read the residue ratchet file or the decommission script. */
export function neonZeroRatchetGuards(
  files: string[],
  read: (p: string) => string = p => readFileSync(join(ROOT, p), 'utf8')
): string[] {
  return files.filter(f => {
    const text = read(f);
    return (
      (/NEON-ZERO/.test(text) && /ratchet/i.test(text)) ||
      /residue-ratchet\.json|decommission-neon\.mjs/.test(text)
    );
  });
}

const found = neonZeroRatchetGuards(allTestFiles()).filter(
  f => !f.endsWith('neon-zero-guards-in-preflight.test.ts')
);

describe('every NEON-ZERO ratchet guard is on the preflight list', () => {
  // the shared list plus the tests that carry their own marker (GUARD-MARKS-1222): preflight.sh runs both
  const listed = [...listedRepoWideGuards(), ...markedGuards().fast];
  it('finds the known ones (the finder itself is not empty)', () => {
    expect(found).toContain('tests/unit/no-prisma-in-routes.test.ts');
    expect(found).toContain('packages/cf-migrate/test/decommission-guards.test.ts');
  });
  it('each is marked or listed, so preflight.sh runs it whatever changed', () => {
    const missing = found.filter(f => !listed.includes(f));
    expect(missing, `add the line "// @repo-wide-guard" to: ${missing.join(', ')}`).toEqual([]);
  });
  it('the finder flags a new guard that says NEON-ZERO and ratchet, or reads the residue file', () => {
    const fake: Record<string, string> = {
      'a.test.ts': '// NEON-ZERO ratchet',
      'b.test.ts': "readFileSync('scripts/cf/residue-ratchet.json')",
      'c.test.ts': 'nothing',
    };
    expect(neonZeroRatchetGuards(Object.keys(fake), p => fake[p])).toEqual([
      'a.test.ts',
      'b.test.ts',
    ]);
  });
});
