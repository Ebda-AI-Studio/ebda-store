import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Register row 3676: the first-shop journey signs up faster than the form-timestamp gate (SIGNUP_MIN_FILL_MS, default 3000 ms)
// allows, so it flaked in the merge queue. The local api Worker of that stack must run with the gate at 0, like every other test config.
describe('first-shop e2e stack: sign-up form-timestamp gate', () => {
  const stack = readFileSync('tests/first-shop-e2e/stack.mjs', 'utf8');
  it('gives the api Worker SIGNUP_MIN_FILL_MS = 0', () => {
    expect(stack).toMatch(/SIGNUP_MIN_FILL_MS:\s*'0'/);
  });
  it('the gate default stays on in production code (3000 ms)', () => {
    expect(readFileSync('apps/api/src/lib/abuse-config.ts', 'utf8')).toMatch(
      /intEnv\('SIGNUP_MIN_FILL_MS', 3000, 0\)/
    );
  });
});
