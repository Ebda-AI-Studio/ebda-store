import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// Ruling LIKE-LONG-1. workerd's SQLite (a store's Durable Object AND D1) throws when a LIKE pattern is over 50 bytes, and an Arabic
// letter is 2 bytes: a pasted 25-letter name turned every admin list into a 500. A typed term becomes SQL in ONE place,
// `likeTerm` (packages/shared/src/search/like-term.ts), which switches to instr()/substr() past the limit. This guard fails when
// runtime code puts a LIKE over anything but a short literal without going through it.
//
// What it flags: `LIKE ?`, `LIKE ?1`, `LIKE ${...}`, `LIKE col || ...`, `LIKE some_name` in any non-test source of
// packages/repo/src, apps/api/src, apps/accounts/src, packages/shared/src. A LIKE over a short quoted literal is not a search
// (the schema scan in packages/cf-schema/test/like-glob-limits.test.ts already pins literal lengths).
const ROOT = path.resolve(__dirname, '../..');
const DIRS = ['packages/repo/src', 'apps/api/src', 'apps/accounts/src', 'packages/shared/src'];

// A LIKE whose pattern is NOT a term a person typed, each with the reason it cannot exceed 50 bytes or never runs on SQLite.
// packages/cf-schema/test/like-glob-limits.test.ts substitutes 36-char ids into the patterns of the first group.
const ALLOWED: Record<string, string> = {
  'packages/repo/src/do/ledger.ts':
    'patterns built from a uuid + a short suffix (like-glob-limits.test.ts)',
  'packages/repo/src/do/stock-books.ts': 'a short fixed suffix bound as ?',
  'packages/repo/src/do/books-journals.ts':
    'uuid + ":recv:%" = 43 bytes (like-glob-limits.test.ts)',
  'packages/repo/src/do/refund-reconcile.ts': 'one fixed flag-name prefix',
  'packages/repo/src/do/payouts-journals.ts': 'fixed suffix literals',
  'packages/repo/src/do/search.ts':
    'product word-start arms: only words under 3 letters (wordStart) or a 2-letter slice; longer words go to the FTS trigram index',
  'apps/accounts/src/mfa-keys.ts': 'a fixed key prefix',
  'apps/api/src/lib/entity-index-health.ts': 'two fixed key prefixes',
  'apps/api/src/services/inventory.service.ts': 'Postgres ILIKE (no 50-byte limit)',
  'apps/api/src/services/product-search.service.ts': 'raw Postgres LIKE (no 50-byte limit)',
  'apps/api/src/services/admin-search.service.ts': 'Postgres definer function (no 50-byte limit)',
  'apps/api/src/services/customer-search.service.ts': 'raw Postgres query (no 50-byte limit)',
  'apps/api/src/lib/order-search-ids.ts': 'raw Postgres query (no 50-byte limit)',
};

export function findUnsafeLike(src: string): string[] {
  const hits: string[] = [];
  src.split('\n').forEach((line, i) => {
    const t = line.trim();
    if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) return;
    for (const m of line.matchAll(
      /\b(?:NOT\s+)?I?LIKE\s+(?!'|")([^\s)]+)|\blike\s+(?:\?|\$\{)[^\s)]*/g
    ))
      hits.push(`${i + 1}: ${m[0]}`);
    // More spellings of the same hole (row 3508): a quoted start glued to a bound term (`LIKE '%' || ?`), GLOB over a bound or built
    // pattern, a function-style `LIKE(?, col)`, and a pattern that starts on the next line (`LIKE` ends the line).
    for (const m of line.matchAll(
      /\b(?:NOT\s+)?I?LIKE\s+(?:'[^']*'|"[^"]*")\s*(?:\|\||\+)[^)]*|\bGLOB\s+(?!'|")([^\s)]+)|\b(?:I?LIKE|GLOB)\s*\([^)]*|\b(?:NOT\s+)?(?:I?LIKE|GLOB)\s*$/g
    ))
      hits.push(`${i + 1}: ${m[0]}`);
  });
  return hits;
}

const walk = (d: string): string[] =>
  fs.readdirSync(d, { withFileTypes: true }).flatMap(x => {
    const f = path.join(d, x.name);
    if (x.isDirectory()) return x.name === 'node_modules' || x.name === '__tests__' ? [] : walk(f);
    return /\.tsx?$/.test(x.name) && !/\.(test|spec)\.tsx?$/.test(x.name) ? [f] : [];
  });

describe('LIKE-LONG-1: no search goes around likeTerm', () => {
  it('the detector sees a LIKE over a bound or built pattern, and ignores quoted literals', () => {
    expect(findUnsafeLike("WHERE name LIKE ? ESCAPE '\\'")).toHaveLength(1);
    expect(findUnsafeLike('WHERE a NOT LIKE ?1 AND b ILIKE ${x}')).toHaveLength(2);
    expect(findUnsafeLike('WHERE e.id LIKE o.id || ":x"')).toHaveLength(1);
    expect(findUnsafeLike("WHERE k LIKE 'closed_by:%'")).toEqual([]);
    expect(findUnsafeLike('// name LIKE ?')).toEqual([]);
  });

  it('the detector also sees the other spellings (row 3508): quoted start glued to a term, GLOB, LIKE(), pattern on the next line', () => {
    expect(findUnsafeLike("WHERE name LIKE '%' || ? || '%'")).toHaveLength(1);
    expect(findUnsafeLike('WHERE name GLOB ?1')).toHaveLength(1);
    expect(findUnsafeLike('WHERE LIKE(?, name)')).toHaveLength(1);
    expect(findUnsafeLike('WHERE name LIKE\n  ?')).toHaveLength(1);
    expect(findUnsafeLike("WHERE k LIKE 'closed_by:%'")).toEqual([]);
    expect(findUnsafeLike("WHERE k GLOB 'a*'")).toEqual([]);
  });

  it('no runtime source outside the allowlist puts a LIKE over a bound or built pattern', () => {
    const bad: string[] = [];
    for (const d of DIRS)
      for (const f of walk(path.join(ROOT, d))) {
        const rel = path.relative(ROOT, f);
        if (rel in ALLOWED || rel.endsWith('search/like-term.ts')) continue;
        for (const h of findUnsafeLike(fs.readFileSync(f, 'utf8'))) bad.push(`${rel}:${h}`);
      }
    expect(
      bad,
      'route the term through likeTerm() (packages/shared/src/search/like-term.ts)'
    ).toEqual([]);
  });

  it('the Prisma-lite engine turns contains / startsWith / endsWith into SQL only through likeTerm', () => {
    const src = fs.readFileSync(path.join(ROOT, 'packages/repo/src/prisma-lite/engine.ts'), 'utf8');
    expect(src).toMatch(/likeTerm\(col, op, v/);
    expect(findUnsafeLike(src)).toEqual([]);
  });

  it('every allowlisted file still exists (a stale entry would hide a new search)', () => {
    for (const f of Object.keys(ALLOWED)) expect(fs.existsSync(path.join(ROOT, f)), f).toBe(true);
  });
});
