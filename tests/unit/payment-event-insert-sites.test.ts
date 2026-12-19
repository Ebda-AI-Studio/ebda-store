import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { PAYMENT_EVENT_ROW_PROOF } from '../../packages/shared/src/payment-event-words';

/**
 * PAYMENT-WORDS-1217: every place that inserts a payment event is on the list `docs/plans/2026-12-17-payment-event-insert-sites.md`, with
 * the row it gets and whether a test drove it. A new insert site fails here until it is added to the list.
 */
const ROOT = join(__dirname, '..', '..');
const LIST = readFileSync(
  join(ROOT, 'docs/plans/2026-12-17-payment-event-insert-sites.md'),
  'utf8'
);

const walk = (dir: string, out: string[] = []): string[] => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name !== 'node_modules' && name !== 'test') walk(p, out);
    } else if (p.endsWith('.ts') && !p.endsWith('.test.ts') && !p.endsWith('.d.ts')) out.push(p);
  }
  return out;
};
const INSERT =
  /(\baddPaymentEvent|\brecordPaymentEvent|\brecordPaymentEventForStore)\(|\bpaymentEvent\.create\(|INSERT INTO payment_events/;

/** Insert calls per file: comment lines, imports and the function declarations themselves are not call sites. */
function scan(): Map<string, number> {
  const counts = new Map<string, number>();
  for (const base of ['packages/repo/src', 'apps/api/src'])
    for (const f of walk(join(ROOT, base))) {
      const n = readFileSync(f, 'utf8')
        .split('\n')
        .filter(
          l =>
            INSERT.test(l) &&
            !/^\s*(\*|\/\/)/.test(l) &&
            !/\bfunction\s+(addPaymentEvent|recordPaymentEvent)/.test(l)
        ).length;
      if (n) counts.set(relative(ROOT, f), n);
    }
  return counts;
}

interface Site {
  file: string;
  site: string;
  row: string;
  mode: string;
}
const sites: Site[] = LIST.split('\n')
  .filter(l => l.startsWith('| ') && l.includes('/') && !l.startsWith('| File'))
  .map(l => l.split('|').map(c => c.trim()))
  .map(c => ({ file: c[1], site: c[2], row: c[3], mode: c[4] }));

describe('payment event insert sites', () => {
  it('every file that inserts a payment event has exactly as many lines in the list as it has insert calls', () => {
    const listed = new Map<string, number>();
    for (const s of sites) listed.set(s.file, (listed.get(s.file) ?? 0) + 1);
    expect(Object.fromEntries([...scan()].sort())).toEqual(Object.fromEntries([...listed].sort()));
  });

  it('each line names a row that exists and a mode', () => {
    for (const s of sites) {
      expect(s.mode, `${s.file} ${s.site}`).toMatch(/^(driven|careful|n\/a)/);
      if (s.row.startsWith('(')) continue;
      // the first name of the cell is a row (or a `prefix_*` of rows); the rest are shorthand for its variants
      const first = s.row.split(/ \/ |, /)[0].trim();
      const ids = first.endsWith('_*')
        ? Object.keys(PAYMENT_EVENT_ROW_PROOF).filter(k => k.startsWith(first.slice(0, -1)))
        : [first];
      expect(ids.length, `${s.file}: ${first}`).toBeGreaterThan(0);
      for (const r of ids)
        expect(PAYMENT_EVENT_ROW_PROOF[r], `${s.file}: unknown row ${r}`).toBeDefined();
    }
  });

  it('a site marked driven only gets rows that a scenario drives (a careful row is never claimed as driven)', () => {
    for (const s of sites.filter(x => x.mode === 'driven')) {
      const named = s.row.split(/ \/ /).filter(r => PAYMENT_EVENT_ROW_PROOF[r]);
      expect(
        named.some(r => PAYMENT_EVENT_ROW_PROOF[r].mode === 'driven') || named.length === 0,
        `${s.file}: ${s.row}`
      ).toBe(true);
    }
  });
});
