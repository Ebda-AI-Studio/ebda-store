/**
 * Start-up CPU of the API Worker: what only some requests need is not evaluated when the Worker starts. A static value import of
 * one of these packages anywhere in apps/api/src puts it back into the start (they are loaded through lib/lazy-modules.ts).
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = path.resolve(__dirname, '../../apps/api/src');
const LAZY = ['qrcode', 'web-push'];

const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter(f =>
  f.endsWith('.ts')
);

describe('packages kept out of the API start', () => {
  it.each(LAZY)('%s is never imported statically', name => {
    const statically = new RegExp(`^(import|export)\\s+(?!type\\s)[^;]*?from\\s+'${name}'`, 'm');
    const offenders = files.filter(f => statically.test(readFileSync(path.join(SRC, f), 'utf8')));
    expect(offenders).toEqual([]);
  });

  it.each(LAZY)('%s is loaded on first use by lib/lazy-modules.ts', name => {
    expect(readFileSync(path.join(SRC, 'lib/lazy-modules.ts'), 'utf8')).toContain(
      `import('${name}')`
    );
  });
});
