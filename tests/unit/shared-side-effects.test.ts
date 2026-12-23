import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// `sideEffects: false` lets a bundler leave out the @ebda/shared modules a page does not use (row 3701: the storefront home
// shipped the server's disposable-email list). It is only true while no module is imported just to run.
const ROOT = 'packages/shared';
const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return sources(path);
    return /\.tsx?$/.test(e.name) && !/\.test\./.test(e.name) ? [path] : [];
  });

describe('@ebda/shared stays tree-shakeable', () => {
  it('declares no side effects', () => {
    expect(JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).sideEffects).toBe(false);
  });

  it('has no import that exists only to run a module', () => {
    const bare = sources(join(ROOT, 'src')).filter(f =>
      /^\s*import\s+['"]/m.test(readFileSync(f, 'utf8'))
    );
    expect(bare).toEqual([]);
  });
});
