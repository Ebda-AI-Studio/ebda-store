/**
 * API-NODE-LOAD-1 (layer 1 of 2; layer 2 = scripts/ci/api-node-load.mjs, which boots the built dist).
 *
 * Incident: PR #1234 passed every pull-request check, was approved, entered the merge queue and was ejected: a lib file did a
 * static `import { X } from '@ebda-src/repo'`. That name is an alias only the Worker bundler (wrangler.jsonc `alias`) and vitest
 * resolve; `tsc-alias` rewrites only the tsconfig `paths` (`@/*`). In the Node build (`npm run build -w apps/api`, started by the
 * queue-only Integration job as `node apps/api/dist/index.js`) it is MODULE_NOT_FOUND at start-up.
 *
 * This test walks the static value-import closure of the Node entry (apps/api/src/index.ts) and fails on any static value
 * import / `export ... from` of a Workers-only specifier, with file:line and the three fixes. Workers-only = a wrangler.jsonc alias
 * key that is not an installed package (derived, not typed) plus the `cloudflare:` scheme.
 */
import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ROOT,
  SRC,
  workersOnlyAliasKeys,
  isWorkersOnlySpecifier,
  staticValueImports,
  nodeLoadedClosure,
  findOffenders,
  // @ts-expect-error plain .mjs script, no types
} from '../../scripts/ci/api-node-imports.mjs';

const keys: string[] = workersOnlyAliasKeys();

function describeOffenders(bad: { file: string; line: number; spec: string }[]) {
  return bad
    .map(
      b =>
        `  ${b.file}:${b.line}  imports '${b.spec}' as a VALUE.\n` +
        `    '${b.spec}' resolves only in the Worker bundle; the built Node API (dist) cannot load it (MODULE_NOT_FOUND at start-up).\n` +
        `    Fix one of: (1) \`import type { ... } from '${b.spec}'\` if it is only used as a type; (2) a lazy \`await import('${b.spec}')\` ` +
        `inside the Durable-Object-only function that needs it (see apps/api/src/lib/repo-factory.ts); (3) move the file under apps/api/src/cf ` +
        `and keep it out of the Node import graph (nothing reachable from apps/api/src/index.ts may static-import it).`
    )
    .join('\n');
}

describe('API-NODE-LOAD-1: the Node build never static-imports a Workers-only module', () => {
  it('the derived Workers-only list is not vacuous', () => {
    // derived from wrangler.jsonc, so an alias rename or a broken node_modules lookup cannot silently empty the guard
    expect(keys).toContain('@ebda-src/repo');
    const dts = fs.readFileSync(path.join(SRC, 'cf/repo-modules.d.ts'), 'utf8');
    for (const k of keys.filter(k => k.startsWith('@ebda-src/')))
      expect(
        dts,
        `${k} is aliased in wrangler.jsonc but not declared in src/cf/repo-modules.d.ts`
      ).toContain(`'${k}'`);
    // an installed package that is only STUBBED for the Worker still resolves in Node: not forbidden
    expect(keys).not.toContain('pino');
    expect(keys).not.toContain('@ebda/shared');
    expect(keys.some(k => k.startsWith('@ebda/shared/'))).toBe(false); // subpath exports of an installed workspace package
  });

  it('the Node import closure is the real one (not empty, routes in, the Worker entry out)', () => {
    const { files, unresolved } = nodeLoadedClosure();
    const rel = new Set<string>([...files].map(f => path.relative(SRC, f)));
    expect(unresolved).toEqual([]); // a relative import this walker cannot resolve would hide a subtree
    expect(rel.size).toBeGreaterThan(300);
    for (const must of ['index.ts', 'app.ts', 'routes/index.ts', 'lib/repo-factory.ts'])
      expect(rel.has(must), `${must} must be in the Node closure`).toBe(true);
    expect(rel.has('worker.ts')).toBe(false);
  });

  it('no file the Node build loads value-imports a Workers-only module (main, no allowlist)', () => {
    const { files } = nodeLoadedClosure();
    const bad = findOffenders(files, keys);
    expect(bad, `\n${describeOffenders(bad)}\n`).toEqual([]);
  });
});

describe('staticValueImports: what tsc keeps in the Node output', () => {
  const specs = (src: string) => staticValueImports(src).map((i: { spec: string }) => i.spec);
  it('keeps value imports in every shape', () => {
    expect(specs(`import { A } from 'a';`)).toEqual(['a']);
    expect(specs(`import A from 'a';`)).toEqual(['a']);
    expect(specs(`import * as A from 'a';`)).toEqual(['a']);
    expect(specs(`import 'a';`)).toEqual(['a']); // side-effect import
    expect(specs(`import A, { type B } from 'a';`)).toEqual(['a']); // default is a value
    expect(specs(`import { type B, C } from 'a';`)).toEqual(['a']); // one value specifier keeps the import
    expect(specs(`import {\n  A,\n  B,\n} from 'a';`)).toEqual(['a']); // multi-line
    expect(specs(`export * from 'a';`)).toEqual(['a']);
    expect(specs(`export * as ns from 'a';`)).toEqual(['a']);
    expect(specs(`export { A } from 'a';`)).toEqual(['a']);
    expect(specs(`import A = require('a');`)).toEqual(['a']);
  });
  it('drops type-only and dynamic forms', () => {
    expect(specs(`import type { A } from 'a';`)).toEqual([]);
    expect(specs(`import type A from 'a';`)).toEqual([]);
    expect(specs(`import { type A, type B } from 'a';`)).toEqual([]);
    expect(specs(`import {\n  type A,\n  type B,\n} from 'a';`)).toEqual([]);
    expect(specs(`export type { A } from 'a';`)).toEqual([]);
    expect(specs(`export { type A } from 'a';`)).toEqual([]);
    expect(specs(`export type * from 'a';`)).toEqual([]);
    expect(specs(`async function f() { return (await import('a')).x; }`)).toEqual([]);
    expect(specs(`const s = "import { A } from 'a'"; // import { B } from 'b'`)).toEqual([]);
  });
  it('reports the line of the statement', () => {
    expect(
      staticValueImports(`import x from 'x';\n\nimport {\n  y } from '@ebda-src/repo';`)
    ).toEqual([
      { spec: 'x', line: 1 },
      { spec: '@ebda-src/repo', line: 3 },
    ]);
  });
});

describe('isWorkersOnlySpecifier', () => {
  it('matches the derived keys, their subpaths and the cloudflare: scheme only', () => {
    expect(isWorkersOnlySpecifier('@ebda-src/repo', keys)).toBe(true);
    expect(isWorkersOnlySpecifier('@ebda-src/repo/sub', keys)).toBe(true);
    expect(isWorkersOnlySpecifier('@ebda-src/cf-schema', keys)).toBe(true);
    expect(isWorkersOnlySpecifier('cloudflare:workers', keys)).toBe(true);
    expect(isWorkersOnlySpecifier('@ebda-src/repository', keys)).toBe(false); // prefix of the NAME is not a subpath
    expect(isWorkersOnlySpecifier('express', keys)).toBe(false);
    expect(isWorkersOnlySpecifier('@ebda/shared', keys)).toBe(false);
  });
});

describe('closure + offenders on a fixture tree (the #1234 shape)', () => {
  const dirs: string[] = [];
  afterAll(() => dirs.forEach(d => fs.rmSync(d, { recursive: true, force: true })));

  function fixture(files: Record<string, string>) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'api-node-closure-'));
    dirs.push(root);
    const src = path.join(root, 'src');
    for (const [name, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(src, name)), { recursive: true });
      fs.writeFileSync(path.join(src, name), text);
    }
    return { root, src, entry: path.join(src, 'index.ts') };
  }

  const tree = {
    'index.ts': `import app from './app';\nvoid app;`,
    'app.ts': `import routes from './routes';\nexport default routes;`,
    'routes/index.ts': `import { repair } from '../lib/repair';\nexport default repair;`,
    'lib/repair.ts': `import { type Ok } from '@/lib/types';\nimport { RepoThing } from '@ebda-src/repo';\nexport const repair = (o: Ok) => RepoThing(o);`,
    'lib/types.ts': `export type Ok = string;`,
    'worker.ts': `import { X } from '@ebda-src/repo';\nexport default X;`,
    'cf/only.ts': `import { env } from 'cloudflare:workers';\nexport default env;`,
  };

  it('flags the reachable lib file with file:line, ignores worker.ts and src/cf not reachable from the entry', () => {
    const f = fixture(tree);
    const { files, unresolved } = nodeLoadedClosure(f.entry, f.src);
    expect(unresolved).toEqual([]);
    expect([...files].map(x => path.relative(f.src, x)).sort()).toEqual(
      ['app.ts', 'index.ts', 'lib/repair.ts', 'routes/index.ts'] // lib/types.ts is type-only: never loaded
    );
    const bad = findOffenders(files, keys, f.root) as {
      file: string;
      line: number;
      spec: string;
    }[];
    expect(bad).toEqual([
      { file: path.join('src', 'lib', 'repair.ts'), line: 2, spec: '@ebda-src/repo' },
    ]);
    expect(describeOffenders(bad)).toContain('src/lib/repair.ts:2');
  });

  it('is green when the import is type-only or lazy, and when a cloudflare: import hides under src/cf', () => {
    const f = fixture({
      ...tree,
      'lib/repair.ts': `import type { RepoThing } from '@ebda-src/repo';\nexport const repair = async (o: string) => (await import('@ebda-src/repo')).RepoThing(o) as unknown as RepoThing;`,
    });
    const { files } = nodeLoadedClosure(f.entry, f.src);
    expect(findOffenders(files, keys, f.root)).toEqual([]);
  });

  it('follows a re-export chain and catches cloudflare: scheme imports', () => {
    const f = fixture({
      ...tree,
      'lib/repair.ts': `export * from './barrel';`,
      'lib/barrel.ts': `export { env } from 'cloudflare:workers';`,
    });
    const { files } = nodeLoadedClosure(f.entry, f.src);
    expect(findOffenders(files, keys, f.root).map((b: { spec: string }) => b.spec)).toEqual([
      'cloudflare:workers',
    ]);
  });

  it('the repo root used by the guard is the repo root', () => {
    expect(fs.existsSync(path.join(ROOT, 'apps/api/src/index.ts'))).toBe(true);
  });
});
