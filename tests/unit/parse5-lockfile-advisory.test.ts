import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// GHSA-wp8c-jm64-5g84 / CVE-2026-133245 (parse5: two consecutive low surrogates throw out of every parser entry point): affects parse5
// >=7.0.0 <8.1.1. Every parse5 copy in the lockfile must be the patched 8.1.1 or newer; the root package.json `overrides` entry
// "parse5" keeps it so. The audit gate (.github/scripts/audit-gate.mjs) is the authority and runs in CI; this test fails earlier and
// names the copy that is behind, which is how 8.0.1 reached a merge group and ejected #1711 from the queue.
const ROOT = join(__dirname, '../..');
const lock = JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8')) as {
  packages: Record<string, { version?: string }>;
};

const parse5Copies = Object.entries(lock.packages).filter(
  ([path]) => path === 'node_modules/parse5' || path.endsWith('/node_modules/parse5')
);
const num = (v: string) => v.split('-')[0].split('.').map(Number);
const lessThan = (a: string, b: string) => {
  const [x, y] = [num(a), num(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i];
  return false;
};
const atLeast = (v: string, floor: string) => !lessThan(v, floor);

describe('the lockfile carries no vulnerable parse5 (GHSA-wp8c-jm64-5g84)', () => {
  it('finds the parse5 copies it is meant to check', () => {
    expect(parse5Copies.length).toBeGreaterThan(0);
  });
  it('no parse5 in the affected range 7.0.0 to 8.1.1', () => {
    const bad = parse5Copies
      .filter(
        ([, p]) => p.version && atLeast(p.version, '7.0.0') && lessThan(p.version, '8.1.1')
      )
      .map(([path, p]) => `${path}@${p.version}`);
    expect(bad).toEqual([]);
  });
  it('the root overrides entry that keeps it so is present', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
      overrides?: Record<string, unknown>;
    };
    expect(pkg.overrides?.['parse5']).toBe('^8.1.1');
  });
});
