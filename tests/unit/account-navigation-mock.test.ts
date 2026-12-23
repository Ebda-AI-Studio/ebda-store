/**
 * An account page test that stands in for next/navigation without usePathname passes on its own and breaks once a
 * shared part of the page reads it (#1779 left the merge queue for this). Use account/test-navigation.ts.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const account = join(process.cwd(), 'apps/web/src/app/account');

describe('next/navigation in the account page tests', () => {
  it('always answers usePathname', () => {
    const mocking = readdirSync(account, { recursive: true, encoding: 'utf8' })
      .filter(path => /\.test\.tsx?$/.test(path))
      .map(path => ({ path, source: readFileSync(join(account, path), 'utf8') }))
      .filter(({ source }) => source.includes("vi.mock('next/navigation'"));
    expect(mocking.length).toBeGreaterThan(5);
    const without = mocking.filter(({ source }) => !/navigationMock\(|usePathname/.test(source));
    expect(without.map(({ path }) => path)).toEqual([]);
  });
});
