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
  it('prints the read-only custom-domain SELECT and flags a brand host held as domain or pending_domain', () => {
    const q = run(['--sql-domains']);
    expect(q.stdout).toMatch(/^SELECT slug, domain, pending_domain FROM stores/);
    expect(q.stdout).not.toMatch(/\b(UPDATE|DELETE|INSERT)\b/i);
    const rows = JSON.stringify([
      {
        results: [
          { slug: 'amelia', domain: 'ameliaaurum.com', pending_domain: null },
          { slug: 'a', domain: 'myebda.com', pending_domain: null },
          { slug: 'b', domain: null, pending_domain: 'shop.MYEBDA.com' },
          { slug: 'c', domain: 'ebda.store', pending_domain: null },
          { slug: 'd', domain: 'ebda.app', pending_domain: null },
        ],
      },
    ]);
    const r = run([], rows);
    expect(r.status).toBe(1);
    expect(JSON.parse(r.stdout).claimedBrandHosts.map((x: { slug: string }) => x.slug)).toEqual([
      'a',
      'b',
      'c',
      'd',
    ]);
    expect(run([], JSON.stringify([{ slug: 'amelia', domain: 'ameliaaurum.com' }])).status).toBe(0);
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
