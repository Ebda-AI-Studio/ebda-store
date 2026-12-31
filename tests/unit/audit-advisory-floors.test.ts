import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * These advisories have no waiver in .github/audit-allow.json and the blocking production audit gate
 * fails on them, so the lockfile has to stay above their patched versions:
 *   GHSA-f596-whhp-79r4 (CVE-2026-101915), @grpc/grpc-js <= 1.14.5, patched 1.14.6
 *   GHSA-p9q2-3w37-w9wr (CVE-2026-162207), minimatch >= 11.0.0 < 11.0.25, patched 11.0.25
 *   GHSA-2xrw-5p2q-h55j, js-yaml < 4.3.3, patched 4.3.3
 *   GHSA-rx28-c24h-x234 and GHSA-w7p6-25gg-jppr, ws < 8.23.2, patched 8.23.2
 *   GHSA-8862-65x6-997w and GHSA-25qv-j4h4-x525, ws < 8.23.4, patched 8.23.4
 * The floor below is the highest of those patches (8.23.4): a refresh to 8.23.2 or 8.23.3 would still leave the
 * last two advisories open, so 8.23.2 would be a guard that quietly permits them.
 * The nightly Security Audit job caught them on main on 2026-12-30 and again on 2026-12-31; this pins
 * the floors so a lockfile refresh cannot quietly drop back under them.
 */
const lock = JSON.parse(
  readFileSync(path.join(__dirname, '..', '..', 'package-lock.json'), 'utf8')
) as { packages: Record<string, { version?: string }> };

const cmp = (a: string, b: string) => {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
};

describe('lockfile stays above the patched versions of the two open advisories', () => {
  it('@grpc/grpc-js is at or above 1.14.6 everywhere it is installed', () => {
    const installed = Object.entries(lock.packages)
      .filter(
        ([k]) => k === 'node_modules/@grpc/grpc-js' || k.endsWith('/node_modules/@grpc/grpc-js')
      )
      .map(([k, v]) => [k, v.version ?? ''] as const);
    expect(installed.length).toBeGreaterThan(0);
    for (const [where, version] of installed) {
      expect(cmp(version, '1.14.6'), `${where} is ${version}`).toBeGreaterThanOrEqual(0);
    }
  });

  it('js-yaml is at or above 4.3.3 everywhere it is installed', () => {
    const installed = Object.entries(lock.packages)
      .filter(([k]) => /(?:^|\/)node_modules\/js-yaml$/.test(k))
      .map(([k, v]) => [k, v.version ?? ''] as const);
    expect(installed.length).toBeGreaterThan(0);
    for (const [where, version] of installed) {
      expect(cmp(version, '4.3.3'), `${where} is ${version}`).toBeGreaterThanOrEqual(0);
    }
  });

  it('ws is at or above 8.23.4 everywhere it is installed', () => {
    const installed = Object.entries(lock.packages)
      .filter(([k]) => /(?:^|\/)node_modules\/ws$/.test(k))
      .map(([k, v]) => [k, v.version ?? ''] as const);
    expect(installed.length).toBeGreaterThan(0);
    for (const [where, version] of installed) {
      expect(cmp(version, '8.23.4'), `${where} is ${version}`).toBeGreaterThanOrEqual(0);
    }
  });

  it('no minimatch 11.x copy is below 11.0.25', () => {
    const elevens = Object.entries(lock.packages)
      .filter(([k]) => /(?:^|\/)node_modules\/minimatch$/.test(k))
      .map(([k, v]) => [k, v.version ?? ''] as const)
      .filter(([, version]) => version.startsWith('11.'));
    expect(elevens.length).toBeGreaterThan(0);
    for (const [where, version] of elevens) {
      expect(cmp(version, '11.0.25'), `${where} is ${version}`).toBeGreaterThanOrEqual(0);
    }
  });
});
