/**
 * api-node-imports.mjs: which source files does the Node API build load, and do any of them statically
 * import something only the Cloudflare Worker bundler resolves?
 *
 * Why (register FOUND "a PR can pass every PR check and still break the built Node API at start-up", PR #1234):
 * apps/api builds two ways. The Worker bundle (wrangler, alias block in apps/api/wrangler.jsonc) and the Node build
 * (`npm run build -w apps/api` = tsc && tsc-alias into dist, booted by the queue-only Integration Tests job via
 * `node apps/api/dist/index.js`). tsc-alias rewrites only the tsconfig `paths` (`@/*`); it does NOT rewrite
 * `@ebda-src/*` or `cloudflare:*`, so a static value import of one in a file the Node server loads is
 * MODULE_NOT_FOUND at start-up, which no pull-request check used to notice.
 *
 * "Files the Node build loads" = the static value-import closure of apps/api/src/index.ts (the Node entry that
 * `npm start` runs). Edges: `import x from`, `import 'x'`, `export ... from`, `import x = require()`. Not edges:
 * `import type`, an import whose specifiers are all `type`, `export type ... from`, and dynamic `import()` (lazy
 * by design: they run only on the Workers/DO paths that can resolve them).
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const API = path.join(ROOT, 'apps/api');
export const SRC = path.join(API, 'src');
export const NODE_ENTRY = path.join(SRC, 'index.ts');

/** Specifier prefixes Node can never resolve (a URL-like scheme only workerd understands). */
export const WORKERS_ONLY_SCHEMES = ['cloudflare:'];

/**
 * The module names the Worker bundler resolves by itself and Node cannot: every key of wrangler.jsonc `alias`
 * that is not a package installed for apps/api (an installed key, e.g. `pino`, still resolves in Node, only to the
 * real package instead of the stub). Derived from the config, not typed here. Returns exact keys.
 */
export function workersOnlyAliasKeys(apiDir = API) {
  const cfg = ts.parseConfigFileTextToJson(
    path.join(apiDir, 'wrangler.jsonc'),
    readFileSync(path.join(apiDir, 'wrangler.jsonc'), 'utf8')
  );
  if (cfg.error) throw new Error(`wrangler.jsonc did not parse: ${cfg.error.messageText}`);
  const keys = Object.keys(cfg.config.alias ?? {});
  return keys.filter(k => !installedFrom(apiDir, k));
}

/** Does Node resolve `name` (a bare package or a package subpath) from `fromDir`? Looks at node_modules + the package's exports map; builds not needed. */
function installedFrom(fromDir, name) {
  const parts = name.split('/');
  const pkgName = name.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
  const sub = name.slice(pkgName.length); // '' or '/observe'
  let dir = fromDir;
  for (;;) {
    const pkgDir = path.join(dir, 'node_modules', pkgName);
    if (existsSync(pkgDir)) {
      if (!sub) return true;
      const pj = path.join(pkgDir, 'package.json');
      const exp = existsSync(pj) ? JSON.parse(readFileSync(pj, 'utf8')).exports : undefined;
      if (exp === undefined) return existsSync(path.join(pkgDir, sub)); // no exports map: plain file lookup
      return (
        typeof exp === 'object' &&
        Object.keys(exp).some(
          k => k === `.${sub}` || (k.endsWith('*') && `.${sub}`.startsWith(k.slice(0, -1)))
        )
      );
    }
    const up = path.dirname(dir);
    if (up === dir) return false;
    dir = up;
  }
}

/**
 * Does `spec` need the Worker bundler?  `@ebda-src/repo` matches the key `@ebda-src/repo`; a key is also a prefix
 * (`@ebda-src/repo/x`), mirroring esbuild alias semantics.
 */
export function isWorkersOnlySpecifier(spec, keys) {
  if (WORKERS_ONLY_SCHEMES.some(s => spec.startsWith(s))) return true;
  return keys.some(k => spec === k || spec.startsWith(`${k}/`));
}

/**
 * Parse one source text. Returns the static VALUE module references (what tsc keeps in its JS output) as
 * `{ spec, line }`. Dynamic import() and type-only forms are not returned.
 */
export function staticValueImports(text, fileName = 'x.ts') {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  const out = [];
  const add = (node, specNode) => {
    if (!specNode || !ts.isStringLiteralLike(specNode)) return;
    out.push({
      spec: specNode.text,
      line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
    });
  };
  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st)) {
      const c = st.importClause;
      if (c?.isTypeOnly) continue; // import type ...
      if (c && !c.name && c.namedBindings && ts.isNamedImports(c.namedBindings)) {
        const els = c.namedBindings.elements;
        // `import { type A, type B } from 'x'` is erased whole (an empty `{}` too would be a side-effect import: keep that)
        if (els.length > 0 && els.every(e => e.isTypeOnly)) continue;
      }
      add(st, st.moduleSpecifier); // default / namespace / mixed / side-effect
    } else if (ts.isExportDeclaration(st)) {
      if (st.isTypeOnly) continue; // export type ... from
      if (st.exportClause && ts.isNamedExports(st.exportClause)) {
        const els = st.exportClause.elements;
        if (els.length > 0 && els.every(e => e.isTypeOnly)) continue;
      }
      add(st, st.moduleSpecifier); // export * from / export { a } from
    } else if (
      ts.isImportEqualsDeclaration(st) &&
      !st.isTypeOnly &&
      ts.isExternalModuleReference(st.moduleReference)
    ) {
      add(st, st.moduleReference.expression);
    }
  }
  return out;
}

/** Resolve a relative or `@/` specifier to a source file under src, or null (package import, not ours). */
export function resolveLocal(fromFile, spec, srcDir = SRC) {
  let base;
  if (spec.startsWith('.')) base = path.resolve(path.dirname(fromFile), spec);
  else if (spec.startsWith('@/')) base = path.join(srcDir, spec.slice(2));
  else return null;
  const noJs = base.replace(/\.(m|c)?js$/, '');
  for (const cand of [base, noJs]) {
    for (const ext of ['.ts', '.tsx', '.mts', '.cts', '/index.ts']) {
      const f = cand + ext;
      if (existsSync(f) && statSync(f).isFile()) return f;
    }
  }
  return null;
}

/**
 * Walk the static value-import closure from `entry`. Returns { files: Set<abs path>, unresolved: [{from, spec}] }
 * (a relative specifier that resolves to no source file: reported, not guessed).
 */
export function nodeLoadedClosure(entry = NODE_ENTRY, srcDir = SRC) {
  const files = new Set();
  const unresolved = [];
  const stack = [entry];
  while (stack.length) {
    const f = stack.pop();
    if (files.has(f)) continue;
    files.add(f);
    for (const { spec } of staticValueImports(readFileSync(f, 'utf8'), f)) {
      const r = resolveLocal(f, spec, srcDir);
      if (r) stack.push(r);
      else if (spec.startsWith('.') || spec.startsWith('@/')) {
        // a data file (json) or a directory index we do not model
        if (!/\.(json|node)$/.test(spec)) unresolved.push({ from: f, spec });
      }
    }
  }
  return { files, unresolved };
}

/** Offenders across a set of files: `{ file, line, spec }` with the file relative to the repo root. */
export function findOffenders(files, keys, rootDir = ROOT) {
  const bad = [];
  for (const f of files) {
    for (const { spec, line } of staticValueImports(readFileSync(f, 'utf8'), f)) {
      if (isWorkersOnlySpecifier(spec, keys))
        bad.push({ file: path.relative(rootDir, f), line, spec });
    }
  }
  return bad;
}
