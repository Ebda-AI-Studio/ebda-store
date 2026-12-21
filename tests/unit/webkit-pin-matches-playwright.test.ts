/**
 * The scheduled `safari` run on main was red from 2026-12-20: #1554 bumped @playwright/test to 1.66.0 but scripts/ci/webkit-server.sh
 * still pinned the 1.65.2 image, and its own version guard failed the run. That mismatch is knowable from files alone: the Playwright
 * version in package.json and the lockfile must equal the VERSION the WebKit server script pins, and its image must be that tag by digest.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '../..');
const read = (p: string) => readFileSync(path.join(ROOT, p), 'utf8');

const script = read('scripts/ci/webkit-server.sh');
const pinned = /^VERSION=(\S+)$/m.exec(script)?.[1];
const pkg = JSON.parse(read('package.json')) as {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};
const wanted = { ...pkg.dependencies, ...pkg.devDependencies }['@playwright/test'];
const lock = JSON.parse(read('package-lock.json')) as {
  packages: Record<string, { version?: string }>;
};

describe('the WebKit image pin follows Playwright', () => {
  it('reads a pin out of the script (the scan itself works)', () => {
    expect(pinned).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('package.json pins @playwright/test exactly, to the version the script has an image for', () => {
    expect(wanted, 'an exact version, not a range').toMatch(/^\d+\.\d+\.\d+$/);
    expect(wanted).toBe(pinned);
  });

  it('the lockfile resolves @playwright/test and playwright to that same version', () => {
    expect(lock.packages['node_modules/@playwright/test']?.version).toBe(pinned);
    expect(lock.packages['node_modules/playwright']?.version).toBe(pinned);
  });

  it('the image is that version by registry digest, never a floating tag', () => {
    expect(script).toMatch(/^DIGEST=sha256:[0-9a-f]{64}$/m);
    expect(script).toContain('mcr.microsoft.com/playwright:v$VERSION-noble@$DIGEST');
  });
});
