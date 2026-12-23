// @repo-wide-guard
/**
 * A request header that is itself a credential never reaches a log line. The list covers both loggers (Workers: the console
 * logger; Node: pino), and every such header the API names must be on it.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createConsoleLogger, SECRET_HEADERS } from '../../apps/api/src/lib/console-logger';

const SRC = join(__dirname, '../../apps/api/src');
const SECRET_LOOKING =
  /['"](x-[a-z0-9-]*(?:token|secret|key|sig|auth|hmac|session)[a-z0-9-]*)['"]/gi;
/** Header names that look like a credential and carry none: local test switches. */
const NOT_SECRET = new Set(['x-dev-authstate-delay-ms', 'x-dev-authstate-stall']);

const named = () => {
  const found = new Set<string>();
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, e.name);
      if (e.isDirectory()) walk(path);
      else if (/\.ts$/.test(e.name) && !/\.test\.ts$/.test(e.name))
        for (const m of readFileSync(path, 'utf8').matchAll(SECRET_LOOKING))
          found.add(m[1]!.toLowerCase());
    }
  };
  walk(SRC);
  return [...found].filter(h => !NOT_SECRET.has(h));
};

afterEach(() => vi.restoreAllMocks());

describe('secret headers are redacted from logs', () => {
  it.each([
    'authorization',
    'cookie',
    'set-cookie',
    'x-builder-preview-token',
    'x-agent-key',
    'x-merchant-key',
    'x-order-view-token',
    'x-ebda-webhook-secret',
    'x-kashier-signature',
    'x-session-id',
    // credentials whose names hold none of the scanned words, so only these cases hold them
    'x-order-status-link',
    'x-hop-timing',
    'x-ebda-ssr-v2',
  ])('%s', header => {
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation(l => void lines.push(String(l)));
    createConsoleLogger().info({ req: { headers: { [header]: 'very-secret-value' } } }, 'x');
    expect(lines.join('')).not.toContain('very-secret-value');
  });

  it('every credential-looking header the API names is on the list', () => {
    const found = named();
    expect(found.length).toBeGreaterThan(10); // control: the scan reads the source
    expect(found.filter(h => !SECRET_HEADERS.includes(h))).toEqual([]);
  });

  it('the pino logger takes the same list', () => {
    expect(readFileSync(join(SRC, 'lib/logger.ts'), 'utf8')).toContain('SECRET_HEADERS.map');
  });
});
