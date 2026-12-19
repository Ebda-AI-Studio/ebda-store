/**
 * Ruling ID-15 (amended 2026-12-19, Ahmad: "Make it longer 30 days"): the fresh-login limit for platform-admin power is ONE
 * number, enforced by two services. The identity service refuses to mint `pa` past it and the Store API refuses a `pa` token
 * past it; if they ever differ, one side answers REAUTH_REQUIRED while the other still grants, so both must read the shared
 * constant and it must be 30 days.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PLATFORM_ADMIN_MAX_AUTH_AGE_SECONDS } from '../../packages/shared/src/auth-policy';

const root = resolve(__dirname, '../..');
const read = (p: string) => readFileSync(resolve(root, p), 'utf8');

describe('platform-admin re-authentication limit (Ruling ID-15)', () => {
  it('is 30 days', () => {
    expect(PLATFORM_ADMIN_MAX_AUTH_AGE_SECONDS).toBe(30 * 24 * 3600);
  });

  it('the identity service derives its limit from the shared constant, not a number of its own', () => {
    const src = read('apps/accounts/src/app.ts');
    expect(src).toMatch(
      /export const SUPER_ADMIN_MAX_AUTH_AGE_MS = PLATFORM_ADMIN_MAX_AUTH_AGE_SECONDS \* 1000;/
    );
    expect(src).toMatch(/from '\.\.\/\.\.\/\.\.\/packages\/shared\/src\/auth-policy'/);
  });

  it('the Store API derives its limit from the shared constant, not a number of its own', () => {
    const src = read('apps/api/src/middleware/auth.ts');
    expect(src).toMatch(
      /export const SUPER_ADMIN_MAX_AUTH_AGE_SECONDS = PLATFORM_ADMIN_MAX_AUTH_AGE_SECONDS;/
    );
  });

  it('no other copy of the old 12-hour limit remains in either enforcer', () => {
    for (const p of ['apps/accounts/src/app.ts', 'apps/api/src/middleware/auth.ts'])
      expect(read(p)).not.toMatch(/MAX_AUTH_AGE_(MS|SECONDS) = 12 \* 3600/);
  });
});
