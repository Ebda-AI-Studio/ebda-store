import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// GHSA-rfgr-cjwv-66j6 (node-semver ReDoS in range parsing): affects semver >=6.0.0 <6.3.2. Every nested semver 6 copy in the lockfile must be
// the patched 6.3.2 or newer; the root package.json `overrides` entry "semver@^6" keeps it so. The audit gate (.github/scripts/audit-gate.mjs)
// is the authority and runs in CI; this test fails earlier and names the packages that pull a vulnerable copy.
const ROOT = join(__dirname, '../..');
const lock = JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8')) as {
  packages: Record<string, { version?: string }>;
};

const semverCopies = Object.entries(lock.packages).filter(
  ([path]) => path === 'node_modules/semver' || path.endsWith('/node_modules/semver')
);
const num = (v: string) => v.split('-')[0].split('.').map(Number);
const lessThan = (a: string, b: string) => {
  const [x, y] = [num(a), num(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i];
  return false;
};

describe('the lockfile carries no vulnerable semver (GHSA-rfgr-cjwv-66j6)', () => {
  it('finds the semver copies it is meant to check', () => {
    expect(semverCopies.length).toBeGreaterThan(3);
  });
  it('no semver 6.x below 6.3.2', () => {
    const bad = semverCopies
      .filter(([, p]) => p.version && p.version.startsWith('6.') && lessThan(p.version, '6.3.2'))
      .map(([path, p]) => `${path}@${p.version}`);
    expect(bad).toEqual([]);
  });
  it('the root overrides entry that keeps it so is present', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
      overrides?: Record<string, unknown>;
    };
    expect(pkg.overrides?.['semver@^6']).toBe('6.3.2');
  });
});
