import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

// EBDA-API-2H (2026-12-12): on the Worker a promise belongs to the request that made it, so a promise kept on a module or
// a long-lived object and awaited by a LATER request fails once the first request ends. In-flight loads are shared with
// `SharedFlight` (apps/api/src/lib/shared-flight.ts: waitUntil keeps the leader alive, a follower stops waiting at a limit) or
// `requestInflight` (apps/api/src/lib/request-memo.ts, one request only); a value shared across requests is cached SETTLED. This gate fails on a new module-level or class-field promise in apps/api/src.
const ROOT = join(__dirname, '../..');
const SRC = join(ROOT, 'apps/api/src');

// path -> why the promise it keeps is allowed to outlive a request
const ALLOWED: Record<string, string> = {
  'apps/api/src/lib/after-tenant-commit.ts':
    'inFlightDrains: only awaited by the Node graceful shutdown (awaitDeferredWork), never by a request',
  'apps/api/src/services/alerts.service.ts':
    'inFlightAlerts: only awaited by the Node graceful shutdown (awaitInFlightAlerts), never by a request',
  'apps/api/src/lib/public-cache.ts':
    'fillTimeouts: a WeakMap KEYED by a SharedFlight promise for DEV_STATS notes; the promise is never awaited from it',
  'apps/api/src/lib/barcode-png/render.ts':
    'a lazy module import (no request I/O), retried when it fails',
  'apps/api/src/smart-layer/help-index.ts':
    'a lazy module import (no request I/O), retried when it fails',
  'apps/api/src/worker.ts':
    'redisReady: redis.connect() on the Worker opens no socket (AuthState + KV) and settles in the tick that made it; left for a separate change of the Worker entry',
  'apps/api/src/services/payment-providers/gateway-http.ts':
    'IdempotencyCache: keeps one gateway call per key so a retry cannot charge or refund twice; changing it is an owner decision (raised on #1426)',
};

const PATTERNS = [
  // a field on a class: `private readonly x = new Map<string, { value: Promise<...> }>()` or `private x: Promise<...> | null`
  /^\s+(?:(?:private|protected|public|readonly|static)\s+)+\w+\s*(?::[^=;]*\bPromise<|=\s*new\s+(?:Map|WeakMap|Set)<[^(]*\bPromise<)/,
  // a module-level binding: `let x: Promise<...> | null = null` or `const x = new Map<string, Promise<...>>()`
  /^(?:export\s+)?(?:let|const|var)\s+\w+\s*(?::[^=;]*\bPromise<|=\s*new\s+(?:Map|WeakMap|Set)<[^(]*\bPromise<)/,
];

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name !== 'node_modules' && name !== '__tests__') out.push(...sources(p));
    } else if (
      /\.tsx?$/.test(name) &&
      !/\.(test|spec)\.tsx?$/.test(name) &&
      !name.endsWith('.d.ts')
    ) {
      out.push(p);
    }
  }
  return out;
}

describe('no promise kept across requests in apps/api/src', () => {
  it('only the allow-listed files keep a promise on a module or a class field', () => {
    const found: string[] = [];
    for (const file of sources(SRC)) {
      const rel = relative(ROOT, file).split('\\').join('/');
      if (ALLOWED[rel]) continue;
      readFileSync(file, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          if (PATTERNS.some(re => re.test(line))) found.push(`${rel}:${i + 1}: ${line.trim()}`);
        });
    }
    expect(found).toEqual([]);
  });

  it('every allow-listed file still has such a promise (drop stale entries)', () => {
    for (const rel of Object.keys(ALLOWED)) {
      const text = readFileSync(join(ROOT, rel), 'utf8');
      expect(
        text.split('\n').some(line => PATTERNS.some(re => re.test(line))),
        rel
      ).toBe(true);
    }
  });
});
