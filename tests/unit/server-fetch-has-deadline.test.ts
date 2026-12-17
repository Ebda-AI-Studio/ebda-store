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
  'apps/web/sentry-worker-entry.ts': 'Sentry loading is the next group, not this one',
  'apps/company/src/contact.js':
    'browser script of the contact form (POST); the visitor sees the form state',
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
    if (!/signal|timeout|deadline/i.test(call)) out.push(`${file}:${line}`);
  }
  return out;
}

/** Skips leading whitespace and comments by index (no backtracking regex), then looks for the directive. */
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
    const offenders = files
      .filter(f => !(f in ALLOW))
      .flatMap(f => {
        const src = readFileSync(path.join(ROOT, f), 'utf8');
        return isBrowserFile(src) ? [] : untimedFetches(f, src);
      });
    expect(
      offenders,
      'use fetchWithDeadline (apps/web/src/lib/fetch-deadline.ts), or add the file to ALLOW with the reason'
    ).toEqual([]);
  });

  it('every allow-list entry still exists and still has a bare fetch (no rotting exemptions)', () => {
    for (const f of Object.keys(ALLOW)) {
      const src = readFileSync(path.join(ROOT, f), 'utf8');
      expect(untimedFetches(f, src).length, `${f} no longer needs its exemption`).toBeGreaterThan(
        0
      );
    }
  });
});
