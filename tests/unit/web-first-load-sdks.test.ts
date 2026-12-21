// @vitest-environment node
/**
 * SCALE-31 B: the storefront's first-load script carries neither Sentry nor PostHog (about 242 KB compressed together).
 * Static: a value import of either library anywhere the browser loads up front puts it back into that script.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const WEB = path.resolve(__dirname, '../../apps/web');
const SERVER_ONLY = new Set(['sentry.server.config.ts', 'sentry.edge.config.ts']);
const files = [
  'instrumentation-client.ts',
  ...(readdirSync(path.join(WEB, 'src'), { recursive: true }) as string[])
    .filter(f => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && !SERVER_ONLY.has(f))
    .map(f => `src/${f}`),
];

/** Files with a static value import (or re-export) matching `spec`. `import type` and `import('x')` do not count. */
function staticUsers(spec: RegExp): string[] {
  return files.filter(f =>
    [
      ...readFileSync(path.join(WEB, f), 'utf8').matchAll(
        /^(?:import|export)(?!\s+type\b)(?:[^'";]*?\sfrom)?\s*'([^']+)'/gm
      ),
    ].some(m => spec.test(m[1]!))
  );
}

describe('the storefront first load carries no error or analytics SDK', () => {
  it('only the lazily loaded Sentry module imports the Sentry SDK', () => {
    expect(staticUsers(/^@sentry\//)).toEqual(['src/lib/sentry-client.ts']);
  });

  it('nothing imports posthog-js statically', () => {
    expect(staticUsers(/^posthog-js/)).toEqual([]);
  });

  it('the Sentry module itself is only reached through import()', () => {
    expect(staticUsers(/(^|\/)sentry-client$/)).toEqual([]);
  });
});
