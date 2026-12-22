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

/**
 * The one writer of a suspension and of its end (SUSPEND-TWO-HOLDS-1222). Its writes go through its own `change(...)`; that each of
 * them opens only what nothing else holds is proven by apps/api/workers-do/store-two-holds-d1.test.ts.
 */
const HOLDS = 'services/store-holds.ts';
/** Raw SQL that sets a status: a deleted store's directory row, and the drift repair, which never loosens one. Nothing else may. */
const SQL_STATUS_WRITERS = [
  'lib/store-directory-reconcile.ts (sql)',
  'lib/store-directory-sync.ts (sql)',
  'lib/store-tombstone.ts (sql)',
];
/** POST /__dev/create-store answers only with DEV_STATS=1 (workerd tests): it makes a store as one opened before the rule. */
const TEST_SEAM = 'worker.ts';

describe('every way to open a store asks for the delivery price', () => {
  const found = files.flatMap(f =>
    openingWrites(readFileSync(f, 'utf8')).map(w => ({ file: relative(SRC, f), ...w }))
  );

  it('finds the known writers (the scan still sees them)', () => {
    expect([...new Set(found.map(f => f.file))].sort()).toEqual([
      'services/onboarding.service.ts',
      TEST_SEAM,
    ]);
  });

  it('each one is checked', () => {
    for (const w of found) {
      if (w.file === TEST_SEAM) {
        expect(w.before, w.file).toMatch(/'\/__dev\/create-store'[^\n]*env\.DEV_STATS === '1'/);
        continue;
      }
      expect(w.before, `${w.file}: ${w.call}`).toMatch(/await assertDeliveryBeforeOpening\(/);
    }
  });

  it('each one announces the opening after the write (the setup mails to the owner start there)', () => {
    for (const w of found) {
      if (w.file === TEST_SEAM) continue;
      expect(w.after, w.file).toContain('await announceOpening(');
    }
  });

  it('an admin status change asks guardStatusChange first (price check, a closed store) and announces after the write', () => {
    const holds = readFileSync(join(SRC, HOLDS), 'utf8');
    const admin = holds.slice(holds.indexOf('export async function setStatusAsAdmin('));
    expect(admin.indexOf('await guardStatusChange(')).toBeGreaterThan(0);
    expect(admin.indexOf('await guardStatusChange(')).toBeLessThan(admin.indexOf('await change('));
    const service = readFileSync(join(SRC, 'services/store.service.ts'), 'utf8');
    const at = service.indexOf('await setStatusAsAdmin(');
    expect(at).toBeGreaterThan(0);
    expect(service.slice(at, at + 700)).toContain('await change.written()');
  });

  it('only store-holds.ts suspends a store or writes a suspension reason', () => {
    // a write of any of these keys inside `data`, or of the columns in raw SQL
    const KEY =
      /\b(?:billingSuspended(?:Reason|At)|platformSuspended(?:Reason|At))\s*[:,}]|\bstatus:\s*'suspended'/;
    const SQL =
      /UPDATE\s+"?stores"?\s+SET\s[^;`]*\b(?:status|billing_suspended_\w+|platform_suspended_\w+)"?\s*=/i;
    const writers = new Set<string>();
    for (const f of files) {
      const src = readFileSync(f, 'utf8');
      const file = relative(SRC, f);
      for (const m of src.matchAll(STORE_WRITE)) {
        const call = balanced(src, m.index! + m[0].length - 1);
        const d = call.search(/\bdata:\s*\{/);
        if (d >= 0 && KEY.test(balanced(call, call.indexOf('{', d)))) writers.add(file);
      }
      if (SQL.test(src)) writers.add(`${file} (sql)`);
    }
    expect([...writers].sort()).toEqual(SQL_STATUS_WRITERS);
    // its own writes take `data` by name, so the scan above cannot read them: there is one, behind its conditions
    expect(readFileSync(join(SRC, HOLDS), 'utf8').match(/storeUpdateMany\(tx,/g)).toHaveLength(1);
  });

  it('only the backfill writes the hold `unknown`, the one that lets a held store refund (mayGiveMoneyBack)', () => {
    // the one writer (test above) puts nothing but `admin` or null there
    const holds = readFileSync(join(SRC, HOLDS), 'utf8');
    expect(holds).toContain("platformSuspendedReason: 'admin'");
    expect(holds).not.toMatch(/['"`]unknown['"`]/);
    // and no other migration does
    const root = join(__dirname, '../..');
    const writers = [
      'packages/cf-schema/migrations',
      'packages/database/prisma/migrations',
    ].flatMap(dir =>
      (readdirSync(join(root, dir), { recursive: true }) as string[])
        .filter(f => f.endsWith('.sql'))
        .map(f => join(dir, f))
        .filter(f =>
          readFileSync(join(root, f), 'utf8')
            .replace(/--[^\n]*/g, '')
            .split(';')
            .some(s => s.includes('platform_suspended_reason') && s.includes("'unknown'"))
        )
    );
    expect(writers.sort()).toEqual([
      'packages/cf-schema/migrations/platform/0032_store_platform_hold_backfill.sql',
      'packages/database/prisma/migrations/20261222100000_store_platform_hold/migration.sql',
    ]);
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
