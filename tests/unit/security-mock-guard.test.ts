/** A mock of middleware/security must not stop a test file loading when a route gains a limiter. */
// @repo-wide-guard
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { openLimiters } from '../../apps/api/src/middleware/__tests__/open-limiters';

const ROOT = path.resolve(__dirname, '../..');
const read = (file: string) => readFileSync(path.join(ROOT, file), 'utf8');

const testFiles = ['tests', 'apps/api'].flatMap(dir =>
  readdirSync(path.join(ROOT, dir), { recursive: true, encoding: 'utf8' })
    .filter(f => /\.test\.tsx?$/.test(f) && !f.includes('node_modules'))
    .map(f => path.join(dir, f))
);
const MOCKS = /vi\.(?:mock|doMock)\(\s*['"][^'"]*middleware\/security['"]/;
const KEEPS_THE_REST = /openLimiters|importOriginal|importActual|await orig(?:inal)?\b/;

describe('mocks of middleware/security', () => {
  it('the shared pass-through list has every limiter the module exports', () => {
    const real = [
      ...read('apps/api/src/middleware/security.ts').matchAll(/^export const (\w*Limiter)\b/gm),
    ].map(m => m[1]);
    expect(real.length).toBeGreaterThan(30);
    expect(real.filter(name => !(name in openLimiters))).toEqual([]);
  });

  it('every test that mocks the module spreads that list or the real module', () => {
    const mocking = testFiles.filter(f => MOCKS.test(read(f)));
    expect(mocking.length).toBeGreaterThan(200);
    const self = 'security-mock-guard.test.ts';
    expect(mocking.filter(f => !f.endsWith(self) && !KEEPS_THE_REST.test(read(f)))).toEqual([]);
  });
});
