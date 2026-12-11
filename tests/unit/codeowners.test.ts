/**
 * Canon D05-044 / D07-007: the gate and money/auth files have an owner by the real "last matching pattern wins" rule, each critical file is covered by an
 * EXPLICIT pattern (not just the `*` catch-all), and no pattern is stale. Source template: ebda-foundation docs/codeowners/ebda-store.CODEOWNERS.
 * Same shape as ebda-whatsapp test/codeowners-dependabot.test.ts.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..', '..');
const OWNER = '@voidengineer-911';
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const files = execFileSync('git', ['ls-files'], {
  cwd: ROOT,
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
})
  .split('\n')
  .filter(Boolean);

type Rule = { pattern: string; owners: string[] };
export function parseCodeowners(text: string): Rule[] {
  return text
    .split('\n')
    .map(l => l.trim())
    .filter(l => l && !l.startsWith('#'))
    .map(l => {
      const [pattern = '', ...owners] = l.split(/\s+/);
      return { pattern, owners };
    });
}
/** GitHub-style match for the subset we use: anchored `/x`, directory `x/`, `*`, `**`, bare names anywhere. */
export function matches(pattern: string, path: string): boolean {
  const anchored = pattern.startsWith('/') || pattern.slice(0, -1).includes('/');
  let p = pattern.replace(/^\//, '');
  const dir = p.endsWith('/');
  if (dir) p = p.slice(0, -1);
  const body = p
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '\u0000')
    .replace(/\*/g, '[^/]*')
    .replace(/\u0000/g, '.*');
  const prefix = anchored ? '^' : '(^|/)';
  return new RegExp(dir ? `${prefix}${body}/` : `${prefix}${body}(/.*)?$`).test(path);
}
export function ownersOf(rules: Rule[], path: string): string[] {
  let o: string[] = [];
  for (const r of rules) if (matches(r.pattern, path)) o = r.owners;
  return o;
}
const explicit = (rules: Rule[], path: string) =>
  rules.some(r => r.pattern !== '*' && matches(r.pattern, path));

describe('the matcher (so the coverage test cannot rot into a vacuous pass)', () => {
  const rules = parseCodeowners(
    '*  @a\n/.github/  @b\n/migrations/  @c\n/src/**/*webhook*  @d\nwrangler.jsonc  @e\n'
  );
  it('last match wins, anchored dirs, globs, bare names', () => {
    expect(ownersOf(rules, 'README.md')).toEqual(['@a']);
    expect(ownersOf(rules, '.github/workflows/ci.yml')).toEqual(['@b']);
    expect(ownersOf(rules, 'migrations/0001.sql')).toEqual(['@c']);
    expect(ownersOf(rules, 'src/core/webhook.ts')).toEqual(['@d']);
    expect(ownersOf(rules, 'apps/x/wrangler.jsonc')).toEqual(['@e']);
    expect(ownersOf(rules, 'src/migrations/x.ts')).toEqual(['@a']);
  });
});

describe('CODEOWNERS', () => {
  const rules = parseCodeowners(read('.github/CODEOWNERS'));
  const CRITICAL = [
    '.github/workflows/ci.yml',
    '.github/CODEOWNERS',
    '.github/dependabot.yml',
    'scripts/ci/deploy-change-label.mjs',
    'scripts/ci/deploy-change-paths.json',
    'scripts/foundation/merge-gate.sh',
    'scripts/ops/backup-cf.mjs',
    'foundation.lock.json',
    'apps/api/wrangler.jsonc',
    'apps/accounts/wrangler.jsonc',
    'apps/accounts/src/app.ts',
    'apps/accounts/src/otp.ts',
    'apps/api/src/middleware/auth.ts',
    'apps/api/src/middleware/rbac.ts',
    'apps/api/src/middleware/require-mfa.ts',
    'apps/api/src/routes/payment.routes.ts',
    'apps/api/src/routes/billing-webhook.routes.ts',
    'apps/api/src/services/auth.service.ts',
    'apps/api/src/services/payment-event.service.ts',
    'apps/api/src/cf/auth-state.ts',
    'apps/api/src/mcp/agent-auth.ts',
    'packages/repo/src/do/payments.ts',
    'packages/repo/src/do/refund.ts',
    'packages/repo/src/do/money-ops.ts',
    'packages/repo/src/do/checkout.ts',
    'packages/repo/src/do/ledger.ts',
    'packages/repo/src/do/customer-auth.ts',
  ];
  it('every critical path is tracked, owned, and covered by an explicit pattern', () => {
    for (const p of CRITICAL) {
      expect(files, `${p} is not a tracked file (update CRITICAL)`).toContain(p);
      expect(ownersOf(rules, p), p).toEqual([OWNER]);
      expect(explicit(rules, p), `${p} is only covered by the * catch-all`).toBe(true);
    }
  });
  it('every billing, payment-provider, posting, middleware and accounts file is owned by an explicit pattern', () => {
    const money = files.filter(f =>
      /^(apps\/api\/src\/(services\/(billing|payment-providers|accounting\/posting)\/|middleware\/)|apps\/accounts\/)/.test(
        f
      )
    );
    expect(money.length).toBeGreaterThan(40);
    for (const p of money) {
      expect(ownersOf(rules, p), p).toEqual([OWNER]);
      expect(explicit(rules, p), `${p} only covered by *`).toBe(true);
    }
  });
  it('every tracked money/auth file named in scripts/ci/deploy-change-paths.json has an explicit owner pattern (the two lists cannot drift)', () => {
    const cfg = JSON.parse(read('scripts/ci/deploy-change-paths.json')) as {
      money: string[];
      auth: string[];
      testFile: string;
    };
    const res = [...cfg.money, ...cfg.auth].map(x => new RegExp(x));
    const isTest = new RegExp(cfg.testFile);
    const listed = files.filter(f => !isTest.test(f) && res.some(r => r.test(f)));
    expect(listed.length).toBeGreaterThan(100);
    const bare = listed.filter(f => !explicit(rules, f) || ownersOf(rules, f).join() !== OWNER);
    expect(
      bare,
      'money/auth files with only the * catch-all (add an explicit CODEOWNERS pattern)'
    ).toEqual([]);
  });
  it('every migration is owned by an explicit pattern', () => {
    const m = files.filter(f => /^packages\/(cf-schema|database)\//.test(f));
    expect(m.length).toBeGreaterThan(10);
    for (const p of m) expect(explicit(rules, p), `${p} only covered by *`).toBe(true);
  });
  it('no stale pattern: each non-catch-all pattern matches at least one tracked file', () => {
    for (const r of rules.filter(x => x.pattern !== '*'))
      expect(
        files.some(f => matches(r.pattern, f)),
        `${r.pattern} matches nothing`
      ).toBe(true);
  });
  it('every rule has an owner, an @handle', () => {
    for (const r of rules) {
      expect(r.owners.length, r.pattern).toBeGreaterThan(0);
      for (const o of r.owners)
        expect(o, r.pattern).toMatch(/^@[A-Za-z0-9][A-Za-z0-9-]*(\/[A-Za-z0-9._-]+)?$/);
    }
  });
  it('the checker can say no: a file no explicit rule names is only the catch-all', () => {
    expect(explicit(rules, 'docs/plans/x.md')).toBe(false);
    expect(explicit(rules, 'apps/web/src/app/page.tsx')).toBe(false);
  });
});
