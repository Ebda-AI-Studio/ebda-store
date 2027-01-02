/**
 * The root's own scripts and docs run `tsx` from the repository root: the npm scripts `ai:cost:baseline`, `ai:eval` and
 * `search:eval` run bare `tsx`, `docs/ROLLBACK.md` tells a person to run `npx tsx scripts/r2-orphan-audit.ts` during a
 * recovery, and tests/integration/backfill-slug-redirects.test.ts shells `npx tsx -e ...` from the root. All of them need a
 * tsx binary at the root, which npm only produced by hoisting a workspace's copy: when every workspace moved to ^4.23.18 npm
 * nested six copies and left no root binary, and the integration test failed with "sh: 1: tsx: not found".
 *
 * A root devDependency keeps one hoisted copy whatever the workspaces declare, so this asserts both halves of that: the declaration,
 * and the hoisted `node_modules/tsx` entry in package-lock.json that the declaration is supposed to produce. The declaration alone is
 * the state that bit us (declared, not hoisted), so checking only package.json would pass on a lockfile that has no root binary.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '../..');
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as {
  scripts?: Record<string, string>;
  devDependencies?: Record<string, string>;
};

describe('the root declares the binaries its own scripts run', () => {
  it('tsx is a root devDependency, so `npx tsx` and the root scripts resolve it', () => {
    expect(pkg.devDependencies?.tsx).toBeTruthy();
  });

  it('the root scripts that run tsx are the reason it has to be there', () => {
    const runners = Object.entries(pkg.scripts ?? {})
      .filter(([, cmd]) => /(^|\s)tsx\s/.test(cmd))
      .map(([name]) => name);
    expect(runners).toEqual(expect.arrayContaining(['ai:cost:baseline', 'ai:eval', 'search:eval']));
  });

  it('the lockfile hoists tsx to the root, which is what puts the binary there', () => {
    const lock = JSON.parse(readFileSync(path.join(root, 'package-lock.json'), 'utf8')) as {
      packages?: Record<string, { version?: string }>;
    };
    const hoisted = lock.packages?.['node_modules/tsx'];
    expect(
      hoisted,
      'package-lock.json has no root node_modules/tsx: the declaration alone does not install a root binary'
    ).toBeTruthy();
    const declared = pkg.devDependencies?.tsx ?? '';
    expect(hoisted?.version?.split('.')[0]).toBe(declared.replace(/^[^0-9]*/, '').split('.')[0]);
  });
});
