/**
 * The production audit gate (`.github/scripts/audit-gate.mjs`, `npm audit --omit=dev`) failed on main and in every merge group when
 * advisories were published against two packages already in the lockfile:
 *   - minimatch GHSA-cf2h-pxjq-68xw, GHSA-c859-jr93-m5j4, GHSA-hqmv-qgp3-jx75: fixed in 11.0.8
 *   - terser    GHSA-6jpm-p5cq-9q44:                                             fixed in 5.51.3
 * The fix is an override FLOOR in package.json plus a lockfile that resolves at or above it (never a waiver). This test pins both, so
 * a regenerated lockfile or an edited override cannot slide back under the floor without a red here, before the audit job.
 * Raise a floor here together with the override when the next advisory lands; never lower one.
 */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';

// dompurify: GHSA-hrxw-jjj6-2g2j (fixed in 3.5.0) and GHSA-qm7q-q8h9-jg8q (fixed in 3.4.18), red on main from 2026-12-04
const FLOORS: Record<string, string> = {
  minimatch: '11.0.8',
  terser: '5.51.3',
  dompurify: '3.5.0',
};

const root = (f: string) => new URL(`../../${f}`, import.meta.url);
const pkg = JSON.parse(fs.readFileSync(root('package.json'), 'utf8')) as {
  overrides?: Record<string, unknown>;
};
const lock = JSON.parse(fs.readFileSync(root('package-lock.json'), 'utf8')) as {
  packages: Record<string, { version?: string; dev?: boolean }>;
};

const parts = (v: string) =>
  (v.match(/\d+\.\d+\.\d+/)?.[0] ?? '0.0.0').split('.').map(Number) as [number, number, number];
/** a < b, comparing major.minor.patch (a prerelease tag is ignored: none of these packages ships one in range) */
const lessThan = (a: string, b: string) => {
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i];
  return false;
};

describe('audit override floors (minimatch, terser)', () => {
  for (const [name, floor] of Object.entries(FLOORS)) {
    it(`package.json overrides.${name} keeps its lower bound at ${floor} or higher`, () => {
      const range = pkg.overrides?.[name];
      expect(typeof range, `overrides.${name} must exist as a range string`).toBe('string');
      expect(lessThan(range as string, floor), `${name} override ${String(range)} < ${floor}`).toBe(
        false
      );
    });

    it(`package-lock.json resolves no ${name} below ${floor}`, () => {
      const found = Object.entries(lock.packages)
        .filter(
          ([path]) => path === `node_modules/${name}` || path.endsWith(`/node_modules/${name}`)
        )
        .map(([path, p]) => ({ path, version: p.version ?? '0.0.0' }));
      expect(found.length, `${name} is in the lockfile`).toBeGreaterThan(0);
      const below = found.filter(f => lessThan(f.version, floor));
      expect(below, `${name} resolved below ${floor}`).toEqual([]);
    });
  }

  // glob GHSA-c6wh-w8c3-cv3g, fixed in 14.0.6: exceljs pulled 7.2.3 into production. A dev-only copy is outside the blocking gate.
  it('package-lock.json resolves no production glob below 14.0.6', () => {
    const found = Object.entries(lock.packages)
      .filter(([path, p]) => /(^|\/)node_modules\/glob$/.test(path) && !p.dev)
      .map(([path, p]) => ({ path, version: p.version ?? '0.0.0' }));
    expect(found.length, 'glob is in the lockfile').toBeGreaterThan(0);
    expect(found.filter(f => lessThan(f.version, '14.0.6'))).toEqual([]);
  });

  // unzipper GHSA-2756-j7rr-9464, fixed in 0.12.4, red in the merge queue from 2026-12-08: exceljs pulled 0.10.14 into production.
  it('package-lock.json resolves no unzipper below 0.12.4', () => {
    const found = Object.entries(lock.packages)
      .filter(([path]) => /(^|\/)node_modules\/unzipper$/.test(path))
      .map(([path, p]) => ({ path, version: p.version ?? '0.0.0' }));
    expect(found.length, 'unzipper is in the lockfile').toBeGreaterThan(0);
    expect(found.filter(f => lessThan(f.version, '0.12.4'))).toEqual([]);
  });
});
