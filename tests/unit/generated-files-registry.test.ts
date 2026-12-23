/**
 * Retro-1222 item 9: generated files are never hand-edited. ONE list (scripts/ci/generated-files.json) names every
 * committed generated file and the command that rewrites it; `npm run gen:all` resolves a rebase conflict in any of
 * them. The list is pinned here so a new *.generated.* file cannot appear without a generator.
 */
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '../..');
const list = JSON.parse(
  readFileSync(path.join(ROOT, 'scripts/ci/generated-files.json'), 'utf8')
) as {
  generators: {
    id: string;
    regenerate: string[];
    check: string[];
    proof: string;
    outputs: string[];
  }[];
  manual: { output: string; generator: string }[];
};
const attributes = readFileSync(path.join(ROOT, '.gitattributes'), 'utf8');
const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {
  scripts: Record<string, string>;
};

const tracked = execFileSync('git', ['ls-files'], {
  cwd: ROOT,
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
})
  .split('\n')
  .filter(Boolean);
const registered = new Set([
  ...list.generators.flatMap(g => g.outputs),
  ...list.manual.map(m => m.output),
]);

describe('generated files registry', () => {
  it('every tracked *.generated.* file is registered with its generator', () => {
    const unregistered = tracked.filter(f => /\.generated\.[a-z]+$/.test(f) && !registered.has(f));
    expect(unregistered).toEqual([]);
  });

  it('every registered output exists and is marked generated in .gitattributes', () => {
    const missing = [...registered].filter(f => !existsSync(path.join(ROOT, f)));
    expect(missing).toEqual([]);
    const unmarked = [...registered].filter(
      f =>
        !new RegExp(
          `^${f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+.*linguist-generated`,
          'm'
        ).test(attributes)
    );
    expect(unmarked).toEqual([]);
  });

  it('every generator has a --check and a proof (workflow or unit test) that fails when its output is stale', () => {
    for (const g of list.generators) {
      expect(g.check.join(' ')).toContain('--check');
      expect(
        existsSync(path.join(ROOT, g.proof)),
        `${g.id}: proof file ${g.proof} is missing`
      ).toBe(true);
      const text = readFileSync(path.join(ROOT, g.proof), 'utf8');
      const runsCheck = g.proof.startsWith('.github/workflows/')
        ? text.includes(g.check.slice(1).join(' '))
        : g.outputs.some(o => text.includes(path.basename(o).replace(/\.[a-z]+$/, '')));
      expect(runsCheck, `${g.id}: ${g.proof} does not run the check`).toBe(true);
    }
  });

  it('npm run gen:all runs the registry script', () => {
    expect(pkg.scripts['gen:all']).toBe('node scripts/ci/regen-generated.mjs');
  });
});
