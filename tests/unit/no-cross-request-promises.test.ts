import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

// EBDA-API-2H (2026-12-12): on the Worker a promise belongs to the request that made it, so a promise kept on a module or
// a long-lived object and awaited by a LATER request fails once the first request ends. In-flight loads are shared with
// `SharedFlight` (apps/api/src/lib/shared-flight.ts: waitUntil keeps the leader alive, a follower stops waiting at a limit) or
// `requestInflight` (apps/api/src/lib/request-memo.ts, one request only); a value shared across requests is cached SETTLED. This gate fails on a new module-level or class-field promise in apps/api/src.
const ROOT = join(__dirname, '../..');
const SRC = join(ROOT, 'apps/api/src');

const IDEMPOTENCY =
  'IdempotencyCache keeps one gateway or carrier call per key so a retry cannot charge, refund or book twice; it holds the ' +
  "call's promise across requests like gateway-http.ts#entries, and changing it is the same owner decision (raised on #1426)";

// `file#identifier` -> why the promise it keeps is allowed to outlive a request. Keyed by identifier, not by file: a NEW
// promise added to an allow-listed file still fails the gate.
const ALLOWED: Record<string, string> = {
  'apps/api/src/lib/after-tenant-commit.ts#inFlightDrains':
    'only awaited by the Node graceful shutdown (awaitDeferredWork), never by a request',
  'apps/api/src/services/alerts.service.ts#inFlightAlerts':
    'only awaited by the Node graceful shutdown (awaitInFlightAlerts), never by a request',
  'apps/api/src/lib/public-cache.ts#fillTimeouts':
    'a WeakMap KEYED by a SharedFlight promise for DEV_STATS notes; the promise is never awaited from it',
  'apps/api/src/lib/barcode-png/render.ts#masksPromise':
    'a lazy module import (no request I/O), retried when it fails',
  'apps/api/src/lib/barcode-shapes.ts#pending':
    'a lazy module import (no request I/O), retried when it fails',
  'apps/api/src/smart-layer/help-index.ts#corpusPromise':
    'a lazy module import (no request I/O), retried when it fails',
  'apps/api/src/lib/repo-factory.ts#started':
    'ScopedCall is a thenable for ONE model call, made and awaited by the same caller; no long-lived object keeps it',
  'apps/api/src/worker.ts#redisReady':
    'redis.connect() on the Worker opens no socket (AuthState + KV) and settles in the tick that made it; left for a separate change of the Worker entry',
  'apps/api/src/services/payment-providers/gateway-http.ts#entries': IDEMPOTENCY,
  'apps/api/src/services/carriers/aramex.carrier.ts#created': IDEMPOTENCY,
  'apps/api/src/services/carriers/mylerz.carrier.ts#created': IDEMPOTENCY,
  'apps/api/src/services/payment-providers/fawry.provider.ts#created': IDEMPOTENCY,
  'apps/api/src/services/payment-providers/fawry.provider.ts#refunds': IDEMPOTENCY,
  'apps/api/src/services/payment-providers/geidea.provider.ts#created': IDEMPOTENCY,
  'apps/api/src/services/payment-providers/kashier.provider.ts#created': IDEMPOTENCY,
  'apps/api/src/services/payment-providers/kashier.provider.ts#refunds': IDEMPOTENCY,
  'apps/api/src/services/payment-providers/paymob.provider.ts#created': IDEMPOTENCY,
  'apps/api/src/services/payment-providers/paymob.provider.ts#refunds': IDEMPOTENCY,
};

// Each pattern captures the identifier. Line-based, so this is coverage, not proof: a declaration split over several lines,
// or a promise held by a wrapper class other than IdempotencyCache, is not seen.
const PATTERNS = [
  // a field on a class: `private readonly x = new Map<string, { value: Promise<...> }>()` or `private x?: Promise<...> | null`
  /^\s+(?:(?:private|protected|public|readonly|static)\s+)+(\w+)\??\s*(?::[^=;]*\bPromise<|=\s*new\s+(?:Map|WeakMap|Set|Array)<[^(]*\bPromise<)/,
  // a module-level binding: `let x: Promise<...> | null = null` or `const x = new Map<string, Promise<...>>()`
  /^(?:export\s+)?(?:let|const|var)\s+(\w+)\s*(?::[^=;]*\bPromise<|=\s*new\s+(?:Map|WeakMap|Set|Array)<[^(]*\bPromise<)/,
  // a wrapper known to hold promises, anywhere: a field, a module binding or a factory closure an adapter keeps
  /(\w+)\s*(?::[^=;]*)?=\s*new\s+IdempotencyCache</,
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

function scan(): string[] {
  const found: string[] = [];
  for (const file of sources(SRC)) {
    const rel = relative(ROOT, file).split('\\').join('/');
    readFileSync(file, 'utf8')
      .split('\n')
      .forEach((line, i) => {
        for (const re of PATTERNS) {
          const m = re.exec(line);
          if (m) {
            found.push(`${rel}#${m[1]}:${i + 1}: ${line.trim()}`);
            break;
          }
        }
      });
  }
  return found;
}

describe('no promise kept across requests in apps/api/src', () => {
  const found = scan();
  const keyOf = (hit: string) => hit.slice(0, hit.indexOf(':'));

  it('only the allow-listed identifiers keep a promise on a module, a class field or an IdempotencyCache', () => {
    expect(found.filter(hit => !ALLOWED[keyOf(hit)])).toEqual([]);
  });

  it('every allow-listed identifier is still there, once (drop stale entries)', () => {
    for (const key of Object.keys(ALLOWED)) {
      expect(found.filter(hit => keyOf(hit) === key).length, key).toBe(1);
    }
  });
});
