/**
 * Ruling RESOLVE-SWR-2 guard (from #909): the storefront may use a remembered store lookup for hours, so every write of
 * a store's status, plan, address or deletion must clear it. `bustStoreCaches` does: it purges the shop's addresses and
 * `layout:<id>`, the two things the lookup is checked against.
 *
 * The scan looks at each WRITE, not at each file: after the write, on the way out of its function, a clear must follow. A
 * clear on another path of the same file or function does not count. A write whose columns cannot be read from the call
 * (`storeUpdate(tx, args)`) counts as a write of these columns, unless `args` is a constant of the same file.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { epochKeysForTag } from '../../apps/web/store-edge-cache';

const SRC = path.resolve(__dirname, '../../apps/api/src');
const read = (f: string) => readFileSync(path.join(SRC, f), 'utf8');
const files = (readdirSync(SRC, { recursive: true }) as string[]).filter(
  f => f.endsWith('.ts') && !f.endsWith('.test.ts') && !f.includes('__tests__')
);

const MAY_WRITE =
  /\b(storeUpdate|storeUpdateMany|storeUpdateOnDo)\(|\.store\s*\.(update|updateMany|upsert|delete|deleteMany)\(|UPDATE\s+"?stores"?\s/;
const WRITE_FN = /^(storeUpdate|storeUpdateMany|storeUpdateOnDo)$/;
const WRITE_METHOD = /\.store\s*\.(update|updateMany|upsert|delete|deleteMany)$/;
const COLUMN =
  /\b(status|slug|domain|domainStatus|deletedAt|billingSuspendedReason|plan)\b\s*(?=[:,}])/;
const SQL_WRITE =
  /UPDATE\s+"?stores"?\s+SET\b[\s\S]*?"?\b(status|slug|plan|domain|deleted_at)\b"?\s*=[\s\S]*?(WHERE|$)/;
const CLEARS = /\b(bustStoreCaches|bustStoreCachesById)\(/;

/** Clearing functions that live in another file than the write. The test checks that each one clears. */
const CLEARS_ELSEWHERE: Record<string, string> = {
  afterDomainChanged: 'services/domain-claim.service.ts',
};

/** `file#function` -> how many of its writes leave the clearing to `via`, or need none. */
const EXEMPT: Record<string, { writes: number; via?: string; why: string }> = {
  'services/billing/subscription-billing.service.ts#downgradeToFree': {
    writes: 1,
    via: 'services/billing/billing-notify.ts',
    why: 'pushes `downgraded`, or `plan_changed` when the cancellation missed: checked on every path below',
  },
  'services/billing/subscription-billing.service.ts#applyPlan': {
    writes: 1,
    via: 'services/billing/billing-notify.ts',
    why: 'every caller is checked in its own test below',
  },
  'services/store.service.ts#updateStoreThrough': {
    writes: 1,
    via: 'services/store.service.ts',
    why: 'repeats the `tx.store.update` of its caller on the store object: each caller is checked',
  },
  'services/store-holds.ts#write': {
    writes: 1,
    via: 'services/billing/account.service.ts',
    why: 'the one writer of the two holds: account.service runs `afterStatusChange`, StoreService.setStatus `bustStoreCaches`',
  },
  // A claim that is not verified yet writes `domainStatus` only; the lookup neither filters on it nor returns it.
  ...Object.fromEntries(
    ['claim', 'cancelPending', 'release', 'sync', 'activate'].map(fn => [
      `services/domain-claim.service.ts#${fn}`,
      { writes: 1, why: 'a claim without `domain`: pending, failed or dropped' },
    ])
  ),
};

type Fn = ts.FunctionLikeDeclaration;
const isFn = (n: ts.Node): n is Fn =>
  ts.isFunctionDeclaration(n) ||
  ts.isFunctionExpression(n) ||
  ts.isArrowFunction(n) ||
  ts.isMethodDeclaration(n);

function nameOf(fn: ts.Node): string | null {
  const own = (fn as Fn).name;
  if (own) return own.getText();
  const p = fn.parent;
  return p && (ts.isVariableDeclaration(p) || ts.isPropertyAssignment(p)) ? p.name.getText() : null;
}

interface Write {
  line: number;
  fn: string;
  cleared: boolean;
}

/** Every write of a column the lookup depends on, and whether a clear follows it. */
function storeWrites(source: string): Write[] {
  const file = ts.createSourceFile('x.ts', source, ts.ScriptTarget.Latest, true);
  const all: ts.Node[] = [];
  const visit = (n: ts.Node) => {
    all.push(n);
    ts.forEachChild(n, visit);
  };
  visit(file);

  // A named function of this file that clears by itself is a clear too (`afterStatusChange`, `purgeRepaired`, ...).
  const helpers = new Set(Object.keys(CLEARS_ELSEWHERE));
  for (const n of all)
    if (isFn(n) && n.body && nameOf(n) && CLEARS.test(n.body.getText())) helpers.add(nameOf(n)!);
  const clears = (n: ts.Node): boolean => {
    if (ts.isCallExpression(n)) {
      const called = n.expression.getText().split('.').pop()!;
      if (/^(bustStoreCaches|bustStoreCachesById)$/.test(called) || helpers.has(called))
        return true;
    }
    return ts.forEachChild(n, c => clears(c) || undefined) ?? false;
  };

  const writesColumn = (call: ts.CallExpression): boolean => {
    if (/\.(delete|deleteMany)$/.test(call.expression.getText())) return true;
    let args: ts.Node | undefined = call.arguments.at(-1);
    if (args && ts.isIdentifier(args)) {
      const name = args.text;
      args = all.find(
        (n): n is ts.VariableDeclaration => ts.isVariableDeclaration(n) && n.name.getText() === name
      )?.initializer;
    }
    while (args && (ts.isAsExpression(args) || ts.isSatisfiesExpression(args)))
      args = args.expression;
    if (!args || !ts.isObjectLiteralExpression(args)) return true;
    const data = args.properties.filter(
      p => p.name && /^(data|create|update)$/.test(p.name.getText())
    );
    return (
      data.length === 0 ||
      data.some(
        p =>
          !ts.isPropertyAssignment(p) ||
          !ts.isObjectLiteralExpression(p.initializer) ||
          COLUMN.test(p.initializer.getText())
      )
    );
  };

  /** Walk from the write to the end of its outermost function: does a later statement clear? */
  const followed = (write: ts.Node): boolean => {
    let left = false; // an unconditional return: the rest of THIS function does not run
    for (let n = write; n.parent; n = n.parent) {
      const p = n.parent;
      if (isFn(p)) left = false;
      else if (!left && (ts.isBlock(p) || ts.isCaseClause(p))) {
        const list = p.statements as ts.NodeArray<ts.Node>;
        for (const s of list.slice(list.indexOf(n) + 1)) {
          if (clears(s)) return true;
          if (ts.isReturnStatement(s) || ts.isThrowStatement(s)) {
            left = true;
            break;
          }
        }
        if (ts.isReturnStatement(n)) left = true;
      }
    }
    return false;
  };

  return all.flatMap(n => {
    const call =
      ts.isCallExpression(n) &&
      (WRITE_FN.test(n.expression.getText()) || WRITE_METHOD.test(n.expression.getText())) &&
      writesColumn(n);
    const sql =
      (ts.isStringLiteralLike(n) || ts.isTemplateExpression(n)) && SQL_WRITE.test(n.getText());
    if (!call && !sql) return [];
    let fn = '-';
    for (let p = n.parent; p; p = p.parent) if (isFn(p)) fn = nameOf(p) ?? fn;
    const line = file.getLineAndCharacterOfPosition(n.getStart()).line + 1;
    return [{ line, fn, cleared: followed(n) }];
  });
}

/**
 * The plan writes of the billing service leave the clearing to an effect that runs after the commit: `applyPlan(...)` and the
 * write in `downgradeToFree`. Stricter than `storeWrites`: EVERY path from the write to the end must push such an effect.
 */
function planWrites(source: string): Write[] {
  const file = ts.createSourceFile('x.ts', source, ts.ScriptTarget.Latest, true);
  const PUSH = /^effects\.push\(\{\s*kind: '(plan_changed|downgraded)'/;
  type End = 'cleared' | 'left' | 'open';
  const walk = (s: ts.Node, given: string | null): End => {
    if (ts.isExpressionStatement(s)) return PUSH.test(s.getText()) ? 'cleared' : 'open';
    if (ts.isReturnStatement(s)) return 'left';
    if (ts.isBlock(s)) return walkAll(s.statements, given);
    if (!ts.isIfStatement(s)) return 'open';
    const yes = walk(s.thenStatement, given);
    if (s.expression.getText() === given) return yes; // the same condition as the write's own
    const no = s.elseStatement ? walk(s.elseStatement, given) : 'open';
    return yes === 'left' || no === 'left' ? 'left' : yes === no ? yes : 'open';
  };
  const walkAll = (list: readonly ts.Node[], given: string | null): End => {
    for (const s of list) {
      const end = walk(s, given);
      if (end !== 'open') return end;
    }
    return 'open';
  };
  const out: Write[] = [];
  const visit = (n: ts.Node) => {
    ts.forEachChild(n, visit);
    if (!ts.isCallExpression(n)) return;
    let fn: ts.Node = n;
    while (fn.parent && !isFn(fn)) fn = fn.parent;
    const name = nameOf(fn) ?? '-';
    const called = n.expression.getText();
    if (called !== 'applyPlan' && !(called === 'storeUpdate' && name === 'downgradeToFree')) return;
    let end: End = 'open';
    let given: string | null = null;
    for (let c: ts.Node = n; c !== fn && end === 'open'; c = c.parent) {
      const p = c.parent;
      if (ts.isIfStatement(p) && c === p.thenStatement) given = p.expression.getText();
      if (ts.isBlock(p))
        end = walkAll(p.statements.slice(p.statements.indexOf(c as never) + 1), given);
    }
    const line = file.getLineAndCharacterOfPosition(n.getStart()).line + 1;
    out.push({ line, fn: name, cleared: end === 'cleared' });
  };
  visit(file);
  return out;
}

/** Files that are the write itself or its copy, never the first writer. */
const PLUMBING: Record<string, { via?: string; why: string }> = {
  'lib/repo-factory.ts': { why: 'storeUpdate and friends themselves: their callers are checked' },
  'lib/store-directory-sync.ts': {
    via: 'services/store.service.ts',
    why: 'the D1 copy of a write that store.service.ts clears',
  },
  'lib/store-tombstone.ts': {
    via: 'lib/store-directory-reconcile.ts',
    why: 'builds the SQL only; run by the reconciler (purgeRepaired) and by the D1 copy above',
  },
};

describe('a changed store is never served from a remembered lookup', () => {
  it('every write of status, plan, address or deletion is followed by a clear', () => {
    const missing: string[] = [];
    const seen = new Set<string>();
    const exempted: Record<string, number> = {};
    for (const f of files) {
      const src = read(f);
      if (PLUMBING[f] || !MAY_WRITE.test(src)) continue;
      for (const w of storeWrites(src)) {
        seen.add(f);
        if (w.cleared) continue;
        const key = `${f}#${w.fn}`;
        if (EXEMPT[key]) exempted[key] = (exempted[key] ?? 0) + 1;
        else missing.push(`${f}:${w.line} (${w.fn})`);
      }
    }
    for (const known of [
      'services/store.service.ts',
      'services/plan.service.ts',
      'services/billing/account.service.ts',
      'services/billing/subscription-billing.service.ts',
      'lib/store-directory-reconcile.ts',
    ])
      expect([...seen], 'the scan is not empty').toContain(known);
    expect(missing).toEqual([]);
    // exact: one more write in an exempt function is a new write to look at
    expect(exempted).toEqual(
      Object.fromEntries(Object.entries(EXEMPT).map(([k, v]) => [k, v.writes]))
    );
  });

  it('what a write leaves the clearing to does clear', () => {
    for (const { via } of [...Object.values(EXEMPT), ...Object.values(PLUMBING)])
      if (via) expect(read(via), via).toMatch(CLEARS);
    expect(read('routes/public.routes.ts'), 'the lookup uses it: claims must clear').not.toMatch(
      /domainStatus/
    );
    for (const [fn, f] of Object.entries(CLEARS_ELSEWHERE)) {
      const src = read(f);
      const body = src.slice(src.indexOf(`static async ${fn}(`));
      expect(body.slice(0, body.indexOf('\n  }\n')), fn).toMatch(CLEARS);
    }
  });

  it('a clear elsewhere in the file, or on another path of the function, does not count', () => {
    const scan = (body: string) =>
      storeWrites(`async function other(id) { await bustStoreCachesById(id); }
        async function sync(id, args) { ${body} }`).map(w => w.cleared);
    const write = `await withStore(id, async tx => { await storeUpdate(tx, { where: { id }, data: { plan: 'free' } }); return 1; });`;
    expect(scan(`${write} await featureService.invalidateCache(id);`)).toEqual([false]);
    expect(scan(`if (id) { ${write} return; } await bustStoreCachesById(id);`)).toEqual([false]);
    expect(scan(`await bustStoreCachesById(id); ${write}`)).toEqual([false]);
    expect(scan(`await storeUpdate(tx, args);`)).toEqual([false]);
    expect(scan(`const a = { data: { status } }; await storeUpdate(tx, a);`)).toEqual([false]);
    expect(scan(`${write} await bustStoreCachesById(id);`)).toEqual([true]);
    expect(scan(`${write} await other(id);`)).toEqual([true]);
    expect(scan(`await storeUpdate(tx, { data: { taxEnabled: false } });`)).toEqual([]);
  });

  it('every plan write of the billing service is followed, on every path, by an effect that clears the caches', () => {
    const writes = planWrites(read('services/billing/subscription-billing.service.ts'));
    expect(writes.length, 'the scan is not empty').toBeGreaterThan(5);
    expect(writes.filter(w => !w.cleared)).toEqual([]);
  });

  it('an effect on another path than the plan write does not count', () => {
    const push = `effects.push({ kind: 'plan_changed', storeId });`;
    const scan = (body: string) =>
      planWrites(`async function settle(tx, effects) { ${body} }`).map(w => w.cleared);
    expect(scan(`await applyPlan(tx); ${push}`)).toEqual([true]);
    expect(scan(`await applyPlan(tx);`)).toEqual([false]);
    expect(scan(`if (missed) { await applyPlan(tx); return false; } ${push}`)).toEqual([false]);
    expect(scan(`await applyPlan(tx); if (missed) return false; ${push}`)).toEqual([false]);
    expect(scan(`await applyPlan(tx); if (checkout) { ${push} } else if (renewal) {}`)).toEqual([
      false,
    ]);
    expect(scan(`if (a) await applyPlan(tx); await other(); if (a) ${push}`)).toEqual([true]);
    expect(scan(`if (a) await applyPlan(tx); if (b) ${push}`)).toEqual([false]);
  });

  it('what bustStoreCaches purges is what the lookup is checked against', () => {
    const src = read('services/store.service.ts');
    const body = src.slice(src.indexOf('export async function bustStoreCaches('));
    expect(body.slice(0, body.indexOf('\n}\n'))).toMatch(
      /revalidateStorefront\(\{ slug, domain, tags: \[`layout:\$\{storeId\}`/
    );
    expect(epochKeysForTag('layout:store-a-id')).toContain('store/store-a-id');
    // a www address and its bare form are one purge key
    expect(epochKeysForTag('store-domain:www.shop.example')).toEqual(['host/shop.example']);
  });
});
