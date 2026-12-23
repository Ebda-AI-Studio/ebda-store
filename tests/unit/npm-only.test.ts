// @repo-wide-guard
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * This repo installs with npm only. `pnpm … exec <tool>` here does not fail by itself: it installs first and rewrites
 * node_modules. An `engines.pnpm` value that no version satisfies makes pnpm stop before it writes; npm ignores it.
 */
const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'));

describe('npm only', () => {
  it('refuses every pnpm version, in the manifest and in the lock file', () => {
    for (const engines of [
      read('package.json').engines,
      read('package-lock.json').packages[''].engines,
    ]) {
      // Not a version range, so no pnpm release can ever satisfy it.
      expect(engines.pnpm).toBe('this-repo-uses-npm');
    }
  });

  it('keeps no lock file of another package manager', () => {
    const tracked = execFileSync('git', ['ls-files', '*pnpm-lock.yaml', '*yarn.lock'], {
      encoding: 'utf8',
    });
    expect(tracked.trim()).toBe('');
  });
});
