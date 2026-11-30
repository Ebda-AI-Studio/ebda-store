/**
 * A list call that asks for more rows than the route's Zod cap answers 422 and the screen silently shows
 * nothing (register 2026-11-30: inventory badges asked `perPage=500`, the route caps at 100). The API caps
 * stay; callers stay inside them. Static scan of every front-end app: a literal `perPage|limit|pageSize=N`
 * above 100 (the smallest cap any list route enforces) must be listed below WITH proof, read from the API
 * source, that the route it calls really allows N. Anything bigger pages through `collectPages`.
 * Mutation: set the inventory call back to perPage=500, or raise any allow-listed literal, this goes red.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const APPS = ['admin', 'web', 'orders', 'help', 'accounts'];
const SMALLEST_CAP = 100;
const SKIP = new Set(['node_modules', '.next', 'dist', '.open-next', 'coverage']);

function sources(dir: string, out: string[] = []): string[] {
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of names) {
    if (SKIP.has(name)) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) sources(full, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.(test|spec)\./.test(name)) out.push(full);
  }
  return out;
}

const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

/** Over-100 literals that are legitimate: the route (and its real cap) each one calls. */
const ALLOWED: Array<{ urlFragment: string; value: number; apiFile: string; proof: RegExp }> = [
  {
    urlFragment: '/admin/billing/held-webhooks',
    value: 200,
    apiFile: 'apps/api/src/routes/admin.routes.ts',
    proof:
      /'\/billing\/held-webhooks',[\s\S]{0,600}limit: z\.coerce\.number\(\)\.int\(\)\.min\(1\)\.max\(200\)/,
  },
  {
    urlFragment: '/admin/billing/grants',
    value: 200,
    apiFile: 'apps/api/src/routes/admin.routes.ts',
    proof:
      /'\/billing\/grants',[\s\S]{0,400}limit: z\.coerce\.number\(\)\.int\(\)\.min\(1\)\.max\(500\)/,
  },
  {
    urlFragment: '/finance/bank-statements/',
    value: 200,
    apiFile: 'apps/api/src/routes/finance.routes.ts',
    proof:
      /const txListSchema = z\.object\(\{[\s\S]{0,200}perPage: z\.coerce\.number\(\)\.int\(\)\.positive\(\)\.max\(200\)/,
  },
  {
    urlFragment: '/products?',
    value: 200,
    apiFile: 'apps/api/src/services/product.service.ts',
    // ProductService.list clamps (no 422): Math.min(500, ...)
    proof: /const limit = Math\.min\(500, Math\.max\(1, options\.limit \|\| 20\)\)/,
  },
];

const LITERAL = /[?&](?:perPage|limit|pageSize|per_page)=(\d+)/g;

describe('list calls stay inside the API page cap', () => {
  const hits: Array<{ file: string; value: number; line: string }> = [];
  for (const app of APPS) {
    for (const file of sources(join(ROOT, 'apps', app, 'src'))) {
      const lines = readFileSync(file, 'utf8').split('\n');
      lines.forEach((line, idx) => {
        if (/^\s*(\*|\/\/|\/\*)/.test(line)) return; // comments describe, they do not call
        // a URL can be split over lines (template literal): look at this and the previous line
        const ctx = `${lines[idx - 1] ?? ''}\n${line}`;
        for (const m of line.matchAll(LITERAL)) {
          hits.push({ file: relative(ROOT, file), value: Number(m[1]), line: ctx });
        }
      });
    }
  }

  it('the scan sees the front-end sources', () => {
    expect(hits.length).toBeGreaterThan(5);
  });

  it('no literal page size above the smallest cap unless proven against the route', () => {
    const offenders = hits
      .filter(h => h.value > SMALLEST_CAP)
      .filter(h => !ALLOWED.some(a => a.value === h.value && h.line.includes(a.urlFragment)))
      .map(h => `${h.file}: page size ${h.value} > ${SMALLEST_CAP}`);
    expect(offenders).toEqual([]);
  });

  for (const a of ALLOWED) {
    it(`allow-list entry ${a.urlFragment} (${a.value}) is backed by the route source`, () => {
      expect(read(a.apiFile)).toMatch(a.proof);
      expect(a.value).toBeLessThanOrEqual(500);
    });
  }
});
