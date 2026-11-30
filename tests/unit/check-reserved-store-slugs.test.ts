import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

/** The read-only existing-store check (Ruling MYEBDA-LAYOUT-1): it must flag a store holding a newly reserved slug and rename nothing. */
const run = (args: string[], input = '') =>
  spawnSync('node', ['scripts/check-reserved-store-slugs.cjs', ...args], {
    input,
    encoding: 'utf8',
  });

describe('scripts/check-reserved-store-slugs.cjs', () => {
  it('prints the one read-only SELECT', () => {
    const r = run(['--sql']);
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toMatch(/^SELECT slug FROM stores WHERE deleted_at IS NULL/);
    expect(r.stdout).not.toMatch(/\b(UPDATE|DELETE|INSERT)\b/i);
  });
  it('exits 0 for ordinary slugs and 1 with the offenders for newly reserved ones (lines or wrangler JSON)', () => {
    expect(run([], 'amelia\npecanbee\n').status).toBe(0);
    const bad = run([], 'amelia\nshop\ndemo\napi\n');
    expect(bad.status).toBe(1);
    const out = JSON.parse(bad.stdout);
    expect(out.newlyReserved).toEqual(['shop', 'demo']);
    expect(out.alreadyReserved).toEqual(['api']);
    const wrangler = JSON.stringify([{ results: [{ slug: 'amelia' }, { slug: 'checkout' }] }]);
    expect(JSON.parse(run([], wrangler).stdout).newlyReserved).toEqual(['checkout']);
  });
});
