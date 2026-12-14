/**
 * DELIVERY-PRICE-BEFORE-OPEN-1: every writer that can open a store asks `assertDeliveryBeforeOpening` first, and no store is
 * created open. A new writer of `stores.status` fails here until it is checked or listed with a reason.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(__dirname, '../../apps/api/src');
const files = (readdirSync(SRC, { recursive: true }) as string[])
  .filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts') && !f.endsWith('.d.ts'))
  .map(f => join(SRC, f));

/** The text of a call or object from its opening bracket to the matching closing one. */
function balanced(src: string, open: number): string {
  const pairs: Record<string, string> = { '(': ')', '{': '}' };
  const close = pairs[src[open]!]!;
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === src[open]) depth++;
    else if (src[i] === close && --depth === 0) return src.slice(open, i + 1);
  }
  return src.slice(open);
}

const STORE_WRITE =
  /\b(?:storeUpdate|storeUpdateMany|(?:tx|prisma|db|w)\.store\.(?:update|updateMany|upsert))\(/g;

/** Store writes whose `data` can set the status to active, with the 700 characters of code before them. */
function openingWrites(src: string): Array<{ call: string; before: string; after: string }> {
  const out: Array<{ call: string; before: string; after: string }> = [];
  const push = (call: string, at: number) => {
    const d = call.search(/\bdata:\s*\{/);
    if (d < 0) return;
    const data = balanced(call, call.indexOf('{', d));
    // `status` as a written KEY (plain, shorthand or in a conditional spread), unless its value is another literal
    if (!/[{,]\s*status\s*(?:[,}]|:(?!\s*'(?!active)))/.test(data)) return;
    out.push({
      call,
      before: src.slice(Math.max(0, at - 2500), at),
      after: src.slice(at, at + 2500),
    });
  };
  for (const m of src.matchAll(STORE_WRITE))
    push(balanced(src, m.index! + m[0].length - 1), m.index!);
  // the go-live form: the arguments are built first and passed by name
  for (const m of src.matchAll(/const statusArgs = \{/g))
    push(balanced(src, m.index! + m[0].length - 1), m.index!);
  return out;
}

/** Gives back what a billing pause took; it never publishes a closed store (`where: status 'suspended'`). */
const RESTORES = ['services/billing/account.service.ts'];
/** POST /__dev/create-store answers only with DEV_STATS=1 (workerd tests): it makes a store as one opened before the rule. */
const TEST_SEAM = 'worker.ts';

describe('every way to open a store asks for the delivery price', () => {
  const found = files.flatMap(f =>
    openingWrites(readFileSync(f, 'utf8')).map(w => ({ file: relative(SRC, f), ...w }))
  );

  it('finds the known writers (the scan still sees them)', () => {
    expect([...new Set(found.map(f => f.file))].sort()).toEqual([
      'routes/admin.routes.ts',
      'services/billing/account.service.ts',
      'services/onboarding.service.ts',
      'services/provisioning.service.ts',
      'services/store.service.ts',
      TEST_SEAM,
    ]);
  });

  it('each one is checked, or only lifts a suspension', () => {
    for (const w of found) {
      if (RESTORES.includes(w.file)) {
        expect(w.call, w.file).toMatch(/where:\s*\{[^}]*status:\s*'suspended'/);
        continue;
      }
      if (w.file === TEST_SEAM) {
        expect(w.before, w.file).toMatch(/'\/__dev\/create-store'[^\n]*env\.DEV_STATS === '1'/);
        continue;
      }
      expect(w.before, `${w.file}: ${w.call}`).toMatch(
        /await (?:assertDeliveryBeforeOpening|guardStatusChange)\(/
      );
    }
  });

  it('each one announces the opening after the write (the setup mails to the owner start there)', () => {
    for (const w of found) {
      if (RESTORES.includes(w.file) || w.file === TEST_SEAM) continue;
      expect(w.after, w.file).toMatch(/await (?:announceOpening\(|change\??\.written\(\))/);
    }
  });

  it('every writer that can suspend goes through guardStatusChange (it remembers a store that was closed)', () => {
    for (const f of [
      'routes/admin.routes.ts',
      'services/provisioning.service.ts',
      'services/store.service.ts',
    ])
      for (const w of found.filter(x => x.file === f))
        expect(w.before, f).toContain('await guardStatusChange(');
  });

  it('no store is created open', () => {
    for (const f of files) {
      const src = readFileSync(f, 'utf8');
      for (const m of src.matchAll(/\b(?:insertDoStore|(?:tx|prisma)\.store\.create)\(/g)) {
        const call = balanced(src, m.index! + m[0].length - 1);
        if (!call.includes('{')) continue; // the declaration of insertDoStore
        expect(call, relative(SRC, f)).not.toMatch(/\n\s{6,14}status: [^\n]*'active'/);
      }
    }
    const provisioning = readFileSync(join(SRC, 'services/provisioning.service.ts'), 'utf8');
    expect(provisioning).toContain("status = 'inactive',");
  });
});
