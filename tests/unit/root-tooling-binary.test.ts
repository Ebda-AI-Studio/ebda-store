/**
 * The root's own scripts and docs run `tsx` from the repository root: the npm scripts `ai:cost:baseline`, `ai:eval` and
 * `search:eval` run bare `tsx`, `docs/ROLLBACK.md` tells a person to run `npx tsx scripts/r2-orphan-audit.ts` during a
 * recovery, and tests/integration/backfill-slug-redirects.test.ts shells `npx tsx -e ...` from the root. All of them need a
 * tsx binary at the root, which npm only produced by hoisting a workspace's copy: when every workspace moved to ^4.23.18 npm
 * nested six copies and left no root binary, and the integration test failed with "sh: 1: tsx: not found".
 *
 * A root devDependency keeps one hoisted copy whatever the workspaces declare, so this asserts the declaration that does it.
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
});
