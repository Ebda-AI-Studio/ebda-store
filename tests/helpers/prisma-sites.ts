/**
 * The NEON-ZERO call-site counter shared by tests/unit/no-prisma-in-routes.test.ts: every place a Worker source file reaches a
 * Prisma model delegate. Two shapes count:
 *
 *   1. `prisma.<model>...`: the ambient client (the original ratchet).
 *   2. `<param>.<model>.<op>(...)` where `<param>` is a PARAMETER of a named function: a client PASSED IN. Moving a call behind a
 *      client parameter (`function claim(db, ...) { db.providerActivationRequest.updateMany(...) }`, called with `prisma`) must not
 *      hide it from the ratchet, so the call site counts where it is written. An inline callback handed to a call
 *      (`withStore(id, tx => tx.order.findMany())`) gets its client from the framework and is not a passed-in client; a
 *      local `const db = await storeDb(id)` is not a parameter either.
 *
 * Comments never count (a comment that NAMES the old call is not a call).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as ts from 'typescript';

const SCHEMA = readFileSync(
  join(__dirname, '../../packages/database/prisma/schema.prisma'),
  'utf8'
);

/** `ProviderActivationRequest` -> `providerActivationRequest`: the delegate names of the Prisma client. */
const DELEGATES = new Set(
  [...SCHEMA.matchAll(/^model\s+(\w+)\s*\{/gm)].map(m => m[1][0].toLowerCase() + m[1].slice(1))
);
/** The operations of a Prisma model delegate: `a.plan.inverse()` names the `Plan` model but is not a client call. */
const DELEGATE_OPS = new Set([
  'findUnique',
  'findUniqueOrThrow',
  'findFirst',
  'findFirstOrThrow',
  'findMany',
  'create',
  'createMany',
  'createManyAndReturn',
  'update',
  'updateMany',
  'updateManyAndReturn',
  'upsert',
  'delete',
  'deleteMany',
  'count',
  'aggregate',
  'groupBy',
]);
const MAYBE_DELEGATE_CALL = new RegExp(`\\.\\s*(?:${[...DELEGATES].join('|')})\\s*\\.`);

/** `prisma.` call sites, comments stripped. */
export function prismaSites(src: string): number {
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  return (code.match(/\bprisma\s*\.\s*\$?[A-Za-z]/g) ?? []).length;
}

/** Calls on a client PASSED IN as a parameter of a named function (see the header). */
export function passedClientSites(src: string, fileName = 'x.ts'): number {
  if (!MAYBE_DELEGATE_CALL.test(src)) return 0;
  const sf = ts.createSourceFile(fileName, src, ts.ScriptTarget.Latest, true);
  const paramNames = (node: ts.Node): Set<string> => {
    const names = new Set<string>();
    for (let p: ts.Node | undefined = node.parent; p; p = p.parent) {
      if (!ts.isFunctionLike(p)) continue;
      const inlineCallback =
        (ts.isArrowFunction(p) || ts.isFunctionExpression(p)) &&
        !!p.parent &&
        ts.isCallExpression(p.parent);
      if (inlineCallback) continue;
      for (const prm of p.parameters) if (ts.isIdentifier(prm.name)) names.add(prm.name.text);
    }
    return names;
  };
  let n = 0;
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const model = node.expression.expression;
      if (
        ts.isPropertyAccessExpression(model) &&
        ts.isIdentifier(model.expression) &&
        DELEGATES.has(model.name.text) &&
        DELEGATE_OPS.has(node.expression.name.text) &&
        model.expression.text !== 'prisma' &&
        paramNames(node).has(model.expression.text)
      )
        n++;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return n;
}

/** Every counted site of a file: the ambient `prisma.` calls plus the passed-in client calls. */
export function countSites(src: string, fileName?: string): number {
  return prismaSites(src) + passedClientSites(src, fileName);
}
