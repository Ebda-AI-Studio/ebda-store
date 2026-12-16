/**
 * The earn's `[earn-base:N]` tag lives in the ledger description (no structured column). Every reader that hands a ledger
 * description to a person or a file must go through `stripEarnBase`. This pins the helper and the readers.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  earnBaseOf,
  stripEarnBase,
  withEarnBase,
} from '../../packages/shared/src/loyalty-earn-base';

describe('earn base tag helper', () => {
  it('round-trips, hides, and passes null and legacy text through', () => {
    const d = withEarnBase('Points earned from order (1x multiplier)', 100000);
    expect(d).toBe('Points earned from order (1x multiplier) [earn-base:100000]');
    expect(earnBaseOf(d)).toBe(100000);
    expect(stripEarnBase(d)).toBe('Points earned from order (1x multiplier)');
    expect(earnBaseOf('Points earned from order (1x multiplier)')).toBeNull();
    expect(stripEarnBase('Welcome bonus')).toBe('Welcome bonus');
    expect(stripEarnBase(null)).toBeNull();
    expect(stripEarnBase(undefined)).toBeUndefined();
    expect(withEarnBase('x', 0)).toBe('x [earn-base:0]');
  });
});

describe('every reader of a ledger description strips the earn base', () => {
  const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
  it.each([
    ['apps/api/src/services/loyalty.service.ts', 2], // history list: the Durable Object branch and the Postgres branch
    ['apps/api/src/services/auth.service.ts', 1], // the shopper's personal-data export
    ['apps/web/src/app/account/loyalty/loyalty-words.ts', 1], // the shopper's points screen
  ])('%s calls stripEarnBase %i time(s)', (file, n) => {
    expect(read(file).split('stripEarnBase(').length - 1).toBeGreaterThanOrEqual(n);
  });

  it('the admin transactions page reads descriptions from the API history only (no second source to strip)', () => {
    const src = read('apps/admin/src/app/stores/[id]/loyalty/transactions/page.tsx');
    expect(src).toMatch(/\/loyalty\//);
    expect(src).not.toMatch(/earn-base/);
  });

  it('nothing else outside the helper and the earn writer knows the tag text', () => {
    for (const f of [
      'apps/api/src/services/loyalty.service.ts',
      'apps/api/src/services/auth.service.ts',
      'apps/web/src/app/account/loyalty/loyalty-words.ts',
      'packages/repo/src/do/loyalty.ts',
    ])
      expect(read(f), f).not.toContain('[earn-base:');
  });
});
