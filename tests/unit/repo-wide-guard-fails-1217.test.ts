/**
 * PROOF-TESTS-1217 row 3533: a repo-wide guard (tests/repo-wide-guards.txt) really FAILS when its rule is broken in the tree.
 * The guard under proof is tests/unit/brand-name-never-bare.test.ts (BRAND-NAME-1: the brand is never written alone). Its own file
 * holds a scanner probe; this one runs the REAL guard file, unmodified, as a vitest process over a throwaway tree, once clean
 * (green) and once with a single UI string that names the brand bare (red, naming that file and line). The throwaway tree is a
 * temp directory, never this checkout, so no other test can see the broken file; it is removed afterwards.
 */
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  readFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '../..');
const GUARD = 'tests/unit/brand-name-never-bare.test.ts';
const sandbox = mkdtempSync(path.join(tmpdir(), 'guard-proof-1217-'));

function build(): void {
  mkdirSync(path.join(sandbox, 'tests/unit'), { recursive: true });
  copyFileSync(path.join(ROOT, GUARD), path.join(sandbox, GUARD));
  mkdirSync(path.join(sandbox, 'apps/demo/src'), { recursive: true });
  mkdirSync(path.join(sandbox, 'packages/shared/src'), { recursive: true });
  writeFileSync(
    path.join(sandbox, 'apps/demo/src/clean.ts'),
    "export const title = 'Powered by Ebda Store';\n"
  );
  writeFileSync(
    path.join(sandbox, 'packages/shared/src/ok.ts'),
    "export const x = 'Contact Ebda AI Studio';\n"
  );
  writeFileSync(
    path.join(sandbox, 'vitest.config.mjs'),
    "export default { test: { include: ['tests/unit/*.test.ts'] } };\n"
  );
  symlinkSync(path.join(ROOT, 'node_modules'), path.join(sandbox, 'node_modules'));
}

/** Only the tree-walking test of the guard (the second one reads real marketing files this throwaway tree does not have). */
function runGuard() {
  const r = spawnSync(
    process.execPath,
    [
      path.join(ROOT, 'node_modules/vitest/vitest.mjs'),
      'run',
      '--root',
      sandbox,
      '--config',
      path.join(sandbox, 'vitest.config.mjs'),
      '-t',
      'no UI string, email, help/docs page or metadata names the brand bare',
    ],
    { cwd: sandbox, encoding: 'utf8', timeout: 120_000 }
  );
  return { code: r.status, out: `${r.stdout}\n${r.stderr}` };
}

afterAll(() => rmSync(sandbox, { recursive: true, force: true }));

describe('PROOF-TESTS-1217 row 3533: the brand guard goes red when a bare brand is added', () => {
  it('green on a clean tree, red (naming the file and the rule) once one string names the brand alone', () => {
    build();
    const clean = runGuard();
    expect(clean.code, clean.out).toBe(0);

    writeFileSync(
      path.join(sandbox, 'apps/demo/src/broken.ts'),
      "export const banner = 'Welcome to Ebda today';\n"
    );
    const broken = runGuard();
    expect(broken.code, broken.out).not.toBe(0);
    expect(broken.out).toContain('apps/demo/src/broken.ts:1');
    expect(broken.out).toContain('bare "Ebda"');

    // and green again the moment it is removed: the failure was that one line, not the harness
    rmSync(path.join(sandbox, 'apps/demo/src/broken.ts'));
    expect(runGuard().code).toBe(0);
  }, 240_000);

  it('the guard is on the always-run list, and the sandbox is cleaned up by this file', () => {
    const listed = readFileSync(path.join(ROOT, 'tests/repo-wide-guards.txt'), 'utf8');
    expect(listed).toContain(GUARD);
    expect(existsSync(sandbox)).toBe(true); // removed in afterAll, after this test
  });
});
