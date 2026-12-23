import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * SERVER FETCH DEADLINE guard (audit 2026-12-17 item 12, modelled on external-fetch-has-timeout.test.ts for the API).
 * Every `fetch(` that runs on the server in the Next apps goes through `fetchWithDeadline`
 * (apps/web/src/lib/fetch-deadline.ts) or carries its own `signal` / `timeout` / `deadline`. A bare one fails here.
 *
 * Scope: the Next apps (web, admin, orders, company, help, docs, marketing). Skipped on purpose:
 *  - files that start with 'use client' (the browser: the shopper can cancel, and the browser has its own limits),
 *    `public/` assets and `scripts/` (build tooling),
 *  - apps/api (its own guard), apps/status and apps/accounts (Workers with their own deadlines / another PR group).
 * `fetch(` method declarations (`fetch(request: Request): Response {`) and `stub.fetch(` are not calls to the global.
 */
const ROOT = path.resolve(__dirname, '../..');
const APPS = ['web', 'admin', 'orders', 'company', 'help', 'docs', 'marketing'];
const BARE_FETCH = /(?<![.\w$])(?:globalThis\.)?fetch\(/g;

/**
 * file -> why a bare fetch is correct there. Keep this short and honest. A write or a payment is on this list because
 * a deadline would cut it off with the outcome unknown (never retried, never abandoned).
 */
const ALLOW: Record<string, string> = {
  'apps/web/src/lib/fetch-deadline.ts':
    'the helper itself: its fetch( sits inside the timer race that is the deadline',
  'apps/web/src/app/api/v1/[...path]/route.ts':
    'WRITE/MONEY: the shopper-session proxy relays POST/PUT/DELETE (cart, checkout, payments); cutting one off leaves the order or the charge unknown',
  'apps/web/src/app/q/[[...parts]]/route.ts':
    'WRITE: GET /public/qr/scan counts the scan; a cut-off would leave it counted or not',
  'apps/web/src/lib/api.ts':
    'browser client (writes, cart, auth refresh) with its own 45 s abort; has no use-client directive because the server never calls it',
  'apps/web/sentry-worker-entry.ts':
    'the one bare fetch is the company-site proxy (a pass-through of the visitor request, its own timing); the whole file is listed, so a new fetch here needs a reason of its own: see ALLOW_COUNT',
  'apps/company/src/contact.js':
    'browser script of the contact form (POST); the visitor sees the form state',
  'apps/web/src/lib/pwa/sw-source.ts':
    'the text of the shop service worker: its fetch( runs in the shopper browser, which has its own time limit; the server never calls it',
};

/** Files whose bare fetch count is fixed: a second one in the file needs its own review, not the file's exemption. */
const ALLOW_COUNT: Record<string, number> = { 'apps/web/sentry-worker-entry.ts': 1 };

/**
 * `fetch` that is not called here but handed on: a `typeof fetch` parameter, a `= fetch` default or assignment, or `fetch`
 * passed as an argument. The call then happens under another name (`fetcher(`, `ask(`) that BARE_FETCH cannot see.
 */
const ALIAS_FETCH =
  /:\s*typeof\s+fetch\b|=\s*(?:globalThis\.)?fetch\s*[;,)]|[(,]\s*(?:globalThis\.)?fetch\s*[,)]/;
/** A file that hands fetch on must itself run those calls under the deadline helper. */
const HAS_DEADLINE_HELPER = /\b(?:withEdgeDeadline|fetchWithDeadline)\(/;
/** file -> why handing fetch on is correct there without a deadline helper in the file. */
const ALIAS_OK: Record<string, string> = {
  'apps/web/ssr-client-address.ts':
    'the API-forwarding wrapper keeps the platform fetch it replaces (`const inner = globalThis.fetch`); every server read reaches it through fetchWithDeadline or the edge lookups above',
};
export const aliasesFetch = (src: string): boolean => ALIAS_FETCH.test(codeOnly(src));
/** Names that hold `fetch` in a file: `fetcher: typeof fetch`, `const inner = globalThis.fetch;`. */
export function aliasNames(src: string): string[] {
  const code = codeOnly(src);
  const names = new Set<string>();
  for (const m of code.matchAll(/\b([A-Za-z_$][\w$]*)\s*\??:\s*typeof\s+fetch\b/g))
    names.add(m[1]!);
  for (const m of code.matchAll(/\b([A-Za-z_$][\w$]*)\s*=\s*(?:globalThis\.)?fetch\s*[;,)]/g))
    names.add(m[1]!);
  return [...names];
}
/** Lines (1-based) of calls through an alias name that are not inside a withEdgeDeadline( / fetchWithDeadline( call. */
export function uncoveredAliasCalls(src: string, skip: string[] = []): number[] {
  const code = codeOnly(src);
  const names = aliasNames(src).filter(n => !skip.includes(n));
  const covered: Array<[number, number]> = [];
  for (const m of code.matchAll(/\b(?:withEdgeDeadline|fetchWithDeadline)\(/g))
    covered.push([m.index!, closeOf(code, m.index! + m[0].length)]);
  const out: number[] = [];
  for (const n of names) {
    for (const m of code.matchAll(
      new RegExp(`(?<![.\\w$])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\(`, 'g')
    )) {
      if (!covered.some(([a, b]) => m.index! > a && m.index! < b))
        out.push(code.slice(0, m.index!).split('\n').length);
    }
  }
  return out;
}
/** file -> alias names whose calls need no deadline helper in the file, with the reason in the comment. */
const ALIAS_CALL_OK: Record<string, string[]> = {
  // rememberedResolve's `ask` is the inner fetch of the two lookups; both are run under withEdgeDeadline( by their callers.
  'apps/web/store-edge-cache.ts': ['ask'],
};

/** Index of the `)` that closes the call opened right before `from`. */
function closeOf(src: string, from: number): number {
  let depth = 1;
  let i = from;
  while (i < src.length && depth) {
    if (src[i] === '(') depth++;
    else if (src[i] === ')') depth--;
    i++;
  }
  return i;
}

/**
 * The code of `src` with comments and the text of string literals removed (the code inside a template's `${...}` stays), so a
 * deadline is looked for in the call itself: not in a comment, and not in a URL such as `/api/timeout`.
 */
function codeOnly(src: string): string {
  let out = '';
  let i = 0;
  const copyTemplate = (): void => {
    i++; // the opening backtick
    while (i < src.length && src[i] !== '`') {
      if (src[i] === '\\') i += 2;
      else if (src[i] === '$' && src[i + 1] === '{') {
        let depth = 1;
        i += 2;
        out += ' ';
        while (i < src.length && depth) {
          if (src[i] === '{') depth++;
          else if (src[i] === '}') depth--;
          if (depth) out += src[i];
          i++;
        }
      } else i++;
    }
    i++; // the closing backtick
  };
  while (i < src.length) {
    const c = src[i]!;
    if (c === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i++;
    } else if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      i = end < 0 ? src.length : end + 2;
    } else if (c === '"' || c === "'") {
      i++;
      while (i < src.length && src[i] !== c && src[i] !== '\n') i += src[i] === '\\' ? 2 : 1;
      i++;
      out += ' ';
    } else if (c === '`') copyTemplate();
    else {
      out += c;
      i++;
    }
  }
  return out;
}

/** A deadline in the CODE of a call: a `signal`, an `AbortSignal.timeout(`, or a `timeout:` / `deadlineMs:` option. */
const HAS_DEADLINE = /\bsignal\b|\bAbortSignal\.timeout\b|\b(?:timeout|deadlineMs|deadline)\s*:/;

export function untimedFetches(file: string, src: string): string[] {
  const out: string[] = [];
  const lines = src.split('\n');
  for (const m of src.matchAll(BARE_FETCH)) {
    const end = closeOf(src, m.index! + m[0].length);
    const call = src.slice(m.index!, end);
    const line = src.slice(0, m.index!).split('\n').length;
    const lineText = lines[line - 1]!.trim();
    if (lineText.startsWith('//') || lineText.startsWith('*') || lineText.startsWith('/*'))
      continue;
    // `fetch(request: Request): Response {`  - a method declaration, not a call.
    if (/^\s*(?::\s*[^={;]+)?\{/.test(src.slice(end))) continue;
    if (!HAS_DEADLINE.test(codeOnly(call))) out.push(`${file}:${line}`);
  }
  return out;
}

/** Skips leading whitespace and comments by index (no backtracking regex), then looks for the directive. */
/** Value imports of a file (`import type` and `export type` are erased, so they never reach the browser). */
function importSpecifiers(src: string): string[] {
  const out: string[] = [];
  for (const m of src.matchAll(
    /(?:^|\n)\s*(?:import|export)\s+(?!type\b)[^;'"]*?from\s*['"]([^'"]+)['"]/g
  )) {
    out.push(m[1]!);
  }
  for (const m of src.matchAll(/(?:^|\n)\s*import\s*['"]([^'"]+)['"]/g)) out.push(m[1]!);
  for (const m of src.matchAll(/import\(\s*['"]([^'"]+)['"]\s*\)/g)) out.push(m[1]!);
  return out;
}

/** The tracked file an import of `spec` from `from` points at (apps/web: relative paths and the `@/` alias). */
function resolveImport(from: string, spec: string, tracked: Set<string>): string | null {
  let base: string;
  if (spec.startsWith('@/')) base = `apps/web/src/${spec.slice(2)}`;
  else if (spec.startsWith('.')) base = path.posix.join(path.posix.dirname(from), spec);
  else return null;
  for (const c of [
    base,
    ...['.ts', '.tsx', '.js', '.mjs'].map(e => base + e),
    ...['.ts', '.tsx'].map(e => `${base}/index${e}`),
  ]) {
    if (tracked.has(c)) return c;
  }
  return null;
}

/**
 * Every file the BROWSER can load: the 'use client' files and everything they import, transitively. A bare fetch there
 * is browser code (the shopper can cancel it), and the server deadline helper must never be in it: a timeout there is
 * cached or shown as "nothing", which is how a delivery promise could be built from a failed read.
 */
function browserReachable(files: string[]): { reach: Set<string>; via: Map<string, string> } {
  const tracked = new Set(files);
  const reach = new Set<string>();
  const via = new Map<string, string>();
  const queue: string[] = [];
  for (const f of files) {
    if (isBrowserFile(readFileSync(path.join(ROOT, f), 'utf8'))) {
      reach.add(f);
      queue.push(f);
    }
  }
  while (queue.length) {
    const f = queue.pop()!;
    for (const spec of importSpecifiers(readFileSync(path.join(ROOT, f), 'utf8'))) {
      const to = resolveImport(f, spec, tracked);
      if (to && !reach.has(to)) {
        reach.add(to);
        via.set(to, f);
        queue.push(to);
      }
    }
  }
  return { reach, via };
}

const isBrowserFile = (src: string) => {
  let rest = src.trimStart();
  for (;;) {
    if (rest.startsWith('//')) {
      const nl = rest.indexOf('\n');
      if (nl < 0) return false;
      rest = rest.slice(nl + 1).trimStart();
    } else if (rest.startsWith('/*')) {
      const end = rest.indexOf('*/');
      if (end < 0) return false;
      rest = rest.slice(end + 2).trimStart();
    } else break;
  }
  return /^['"]use client['"]/.test(rest);
};

describe('every server-side fetch in the Next apps has a deadline', () => {
  it('the scanner flags a bare fetch in every position and accepts the guarded forms', () => {
    expect(untimedFetches('a.ts', "const r = await fetch('https://x');")).toEqual(['a.ts:1']);
    expect(untimedFetches('a.ts', 'return fetch(u, { headers });')).toEqual(['a.ts:1']);
    expect(untimedFetches('a.ts', 'const p = ok\n  ? fetch(u)\n  : null;')).toEqual(['a.ts:2']);
    expect(untimedFetches('a.ts', 'const p = ok ? null : fetch(u);')).toEqual(['a.ts:1']);
    expect(untimedFetches('a.ts', 'Promise.all([\n    fetch(u),\n  ]);')).toEqual(['a.ts:2']);
    expect(untimedFetches('a.ts', 'await globalThis.fetch(u);')).toEqual(['a.ts:1']);
    expect(untimedFetches('a.ts', 'const send = (u, i) => fetch(u, i);')).toEqual(['a.ts:1']);
    expect(untimedFetches('a.ts', 'await fetchWithDeadline(u, { deadlineMs: 3000 });')).toEqual([]);
    expect(
      untimedFetches('a.ts', 'await fetch(u, { signal: AbortSignal.timeout(5000) });')
    ).toEqual([]);
    expect(untimedFetches('a.ts', 'await stub.fetch(new Request(u));')).toEqual([]);
    expect(
      untimedFetches(
        'a.ts',
        'export default {\n  fetch(request: Request): Response {\n    return x;\n  },\n};'
      )
    ).toEqual([]);
    expect(untimedFetches('a.ts', '// await fetch(u)\n * fetch(u)')).toEqual([]);
  });

  it('a deadline is found in the code of the call, not in a comment or a URL', () => {
    expect(untimedFetches('a.ts', "await fetch('https://x.test/timeout');")).toEqual(['a.ts:1']);
    expect(untimedFetches('a.ts', 'await fetch(`${base}/signal/deadline`);')).toEqual(['a.ts:1']);
    expect(untimedFetches('a.ts', 'await fetch(u, {\n  // signal: later\n});')).toEqual(['a.ts:1']);
    expect(untimedFetches('a.ts', 'await fetch(u, { /* timeout: 5 */ });')).toEqual(['a.ts:1']);
    expect(untimedFetches('a.ts', 'await fetch(u, { signal });')).toEqual([]);
    expect(untimedFetches('a.ts', 'await fetch(`${base}/x`, { signal: ctl.signal });')).toEqual([]);
    expect(untimedFetches('a.ts', 'await fetch(u, { deadlineMs: 3000 });')).toEqual([]);
  });

  it('recognises a browser file by its use-client directive', () => {
    expect(isBrowserFile("'use client';\nimport x from 'y';")).toBe(true);
    expect(isBrowserFile("// comment\n'use client';")).toBe(true);
    expect(isBrowserFile("import x from 'y';\n// 'use client'")).toBe(false);
  });

  it('no un-timed global fetch( on the server outside the documented allow-list', () => {
    const files = execFileSync('git', ['ls-files', ...APPS.map(a => `apps/${a}`)], {
      cwd: ROOT,
      encoding: 'utf8',
    })
      .split('\n')
      .filter(
        f =>
          /\.(?:ts|tsx|js|mjs)$/.test(f) &&
          !/(?:^|\/)(?:__tests__|node_modules|public|scripts)\/|\.test\.|\.d\.ts$/.test(f)
      );
    expect(files.length).toBeGreaterThan(500);
    const { reach } = browserReachable(files);
    const tracked = new Set(files);
    // A file the browser loads that is ALSO imported by a server file (not itself loaded by the browser) runs on the server too:
    // its fetch is a server fetch. Only a 'use client' file, or a module only browser files import, is browser-only.
    // Walked transitively from the server files, stopping at a 'use client' file (its imports are browser code).
    const usedByServer = new Set<string>();
    const queue = files.filter(f => !reach.has(f));
    const seen = new Set(queue);
    while (queue.length) {
      const f = queue.pop()!;
      for (const spec of importSpecifiers(readFileSync(path.join(ROOT, f), 'utf8'))) {
        const to = resolveImport(f, spec, tracked);
        if (!to) continue;
        usedByServer.add(to);
        if (seen.has(to) || isBrowserFile(readFileSync(path.join(ROOT, to), 'utf8'))) continue;
        seen.add(to);
        queue.push(to);
      }
    }
    const browserOnly = (f: string) =>
      reach.has(f) &&
      (isBrowserFile(readFileSync(path.join(ROOT, f), 'utf8')) || !usedByServer.has(f));
    const offenders = files
      .filter(f => !(f in ALLOW) && !browserOnly(f))
      .flatMap(f => untimedFetches(f, readFileSync(path.join(ROOT, f), 'utf8')));
    expect(
      offenders,
      'use fetchWithDeadline (apps/web/src/lib/fetch-deadline.ts), or add the file to ALLOW with the reason'
    ).toEqual([]);
    // fetch handed on under another name (a `fetcher: typeof fetch = fetch` parameter, `ask(`): the file must use the helper
    // Per CALL: every call through such a name must sit inside a withEdgeDeadline( / fetchWithDeadline( call.
    const aliasOffenders = files
      .filter(f => !(f in ALIAS_OK) && !browserOnly(f))
      .flatMap(f => {
        const src = readFileSync(path.join(ROOT, f), 'utf8');
        if (!aliasesFetch(src)) return [];
        if (aliasNames(src).length === 0)
          return HAS_DEADLINE_HELPER.test(codeOnly(src)) ? [] : [`${f} (no deadline helper)`];
        return uncoveredAliasCalls(src, ALIAS_CALL_OK[f] ?? []).map(l => `${f}:${l}`);
      });
    expect(
      aliasOffenders,
      'a call through a handed-on fetch (parameter, default, argument) is not inside withEdgeDeadline( / fetchWithDeadline('
    ).toEqual([]);
  });

  it('the alias scan is per call: one deadline in a file does not cover a second, bare call (self-test)', () => {
    const ok =
      'async function f(fetcher: typeof fetch = fetch) {\n  await withEdgeDeadline(fetcher(u));\n}';
    expect(uncoveredAliasCalls(ok)).toEqual([]);
    expect(uncoveredAliasCalls(`${ok}\nasync function g() {\n  return fetcher(v);\n}`)).toEqual([
      5,
    ]);
    expect(uncoveredAliasCalls('function h(ask: typeof fetch) {\n  return ask(u);\n}')).toEqual([
      2,
    ]);
    expect(
      uncoveredAliasCalls('function h(ask: typeof fetch) {\n  return ask(u);\n}', ['ask'])
    ).toEqual([]);
    expect(uncoveredAliasCalls('const x = obj.fetcher(u);')).toEqual([]);
  });

  it('the alias scan sees fetch handed on under another name (self-test)', () => {
    expect(aliasesFetch('async function f(fetcher: typeof fetch = fetch) {}')).toBe(true);
    expect(aliasesFetch('function g(ask: typeof fetch) {}')).toBe(true);
    expect(aliasesFetch('const inner = globalThis.fetch;')).toBe(true);
    expect(aliasesFetch('run(fetch, 3)')).toBe(true);
    expect(aliasesFetch('const x = { fetch: fetch };')).toBe(false); // a method named fetch, not a hand-over
    expect(aliasesFetch('await fetchWithDeadline(u); // = fetch;')).toBe(false);
    expect(aliasesFetch('const h = wrapped as typeof fetch;')).toBe(false);
  });

  it('the server deadline helper is never in the browser bundle (a timeout there would be cached or shown as "nothing")', () => {
    const files = execFileSync('git', ['ls-files', 'apps/web'], { cwd: ROOT, encoding: 'utf8' })
      .split('\n')
      .filter(
        f =>
          /\.(?:ts|tsx)$/.test(f) &&
          !/(?:^|\/)(?:__tests__|node_modules)\/|\.test\.|\.d\.ts$/.test(f)
      );
    const { reach, via } = browserReachable(files);
    const helper = 'apps/web/src/lib/fetch-deadline.ts';
    const tracked = new Set(files);
    const offenders = [...reach]
      .filter(f =>
        importSpecifiers(readFileSync(path.join(ROOT, f), 'utf8')).some(
          spec => resolveImport(f, spec, tracked) === helper
        )
      )
      .map(f => `${f} (reached from ${via.get(f) ?? 'itself'})`);
    expect(
      offenders,
      'a module the browser loads uses fetchWithDeadline: split the server read from the browser read (see shipping-public-server.ts)'
    ).toEqual([]);
    expect(reach.has(helper)).toBe(false);
  });

  it('the browser-reach scan sees through a shared module (self-test)', () => {
    expect(
      importSpecifiers(
        "import { a } from './x';\nimport type { T } from './t';\nexport * from './y';"
      )
    ).toEqual(['./x', './y']);
    expect(importSpecifiers("const m = await import('../z');")).toEqual(['../z']);
    const tracked = new Set(['apps/web/src/lib/a.ts', 'apps/web/src/lib/b/index.ts']);
    expect(resolveImport('apps/web/src/c/d.tsx', '../lib/a', tracked)).toBe(
      'apps/web/src/lib/a.ts'
    );
    expect(resolveImport('apps/web/src/c/d.tsx', '@/lib/b', tracked)).toBe(
      'apps/web/src/lib/b/index.ts'
    );
    expect(resolveImport('apps/web/src/c/d.tsx', 'react', tracked)).toBeNull();
  });

  it('every allow-list entry still exists and still has a bare fetch (no rotting exemptions)', () => {
    for (const f of Object.keys(ALLOW)) {
      const src = readFileSync(path.join(ROOT, f), 'utf8');
      const n = untimedFetches(f, src).length;
      expect(n, `${f} no longer needs its exemption`).toBeGreaterThan(0);
      if (f in ALLOW_COUNT)
        expect(n, `${f}: a new bare fetch needs its own review`).toBe(ALLOW_COUNT[f]);
    }
    for (const f of Object.keys(ALIAS_OK)) {
      expect(
        aliasesFetch(readFileSync(path.join(ROOT, f), 'utf8')),
        `${f} no longer hands fetch on`
      ).toBe(true);
    }
  });
});
