/**
 * Constitution rule 28 [D12-016] / register row 925 ("targetSize design-guard test" was LEFT): interactive targets are at least 44 px
 * (48 px on one-handed merchant flows). The foundation's `targetSizeIssues` (vendored in packages/shared/src/foundation/design-guards.ts)
 * reads the source of every app; this test runs it over the store's own CSS/TSX as a RATCHET: each file may have no more findings than its
 * recorded baseline (tests/unit/fixtures/target-size-baseline.json), so a new undersized control fails CI while the existing backlog
 * (register rows 738, 750, 814) is burned down, never grown. Lower a count in the fixture when you fix one.
 * Regenerate (only ever downwards, review the diff): `UPDATE_TARGET_SIZE_BASELINE=1 npx vitest run tests/unit/design-target-size-ratchet.test.ts`.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { targetSizeIssues } from '../../packages/shared/src/foundation/design-guards';

const ROOT = join(__dirname, '../..');
const BASELINE = join(__dirname, 'fixtures/target-size-baseline.json');
const APPS = ['admin', 'web', 'orders', 'company', 'marketing', 'accounts'];
// a one-handed merchant flow gets the 48 px floor (directory named merchant-flow, as in the foundation template)
const MERCHANT_FLOW = /(?:^|\/)merchant-flow\//;

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap(n => {
    if (n === 'node_modules' || n === '.next' || n === '.open-next' || n === 'out') return [];
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

function measure(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const app of APPS)
    for (const f of walk(join(ROOT, 'apps', app, 'src'))) {
      if (!/\.(css|tsx)$/.test(f) || /\.(test|spec)\.tsx?$/.test(f)) continue;
      const rel = relative(ROOT, f);
      const n = targetSizeIssues(readFileSync(f, 'utf8'), {
        merchantFlow: MERCHANT_FLOW.test(rel),
      }).length;
      if (n > 0) out[rel] = n;
    }
  return out;
}

describe('interactive targets are at least 44 px (ratchet)', () => {
  const now = measure();
  if (process.env.UPDATE_TARGET_SIZE_BASELINE === '1')
    writeFileSync(BASELINE, `${JSON.stringify(now, null, 2)}\n`);
  const base: Record<string, number> = JSON.parse(readFileSync(BASELINE, 'utf8'));

  it('no file has more undersized targets than its recorded baseline', () => {
    const grew = Object.entries(now)
      .filter(([f, n]) => n > (base[f] ?? 0))
      .map(([f, n]) => `${f}: ${n} > ${base[f] ?? 0}`);
    expect(grew).toEqual([]);
  });

  it('the baseline only holds files that still exist and still have findings (a fixed file must be lowered)', () => {
    const stale = Object.entries(base)
      .filter(([f, n]) => (now[f] ?? 0) < n)
      .map(([f, n]) => `${f}: baseline ${n}, now ${now[f] ?? 0}`);
    expect(stale).toEqual([]);
  });

  it('the guard still catches an undersized control (it is not vacuous)', () => {
    expect(targetSizeIssues('<button className="h-8 w-8">x</button>').length).toBeGreaterThan(0);
    expect(targetSizeIssues('<button className="h-11 min-w-11">x</button>')).toEqual([]);
  });
});
