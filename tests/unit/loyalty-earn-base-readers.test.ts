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

describe('earn base tag parsing is linear (CodeQL polynomial regex)', () => {
  it('a 100k-tab or 100k-bracket description is parsed in well under a second', () => {
    for (const filler of ['\t', ' ', '[earn-base:', '[earn-base:1']) {
      const hostile = filler.repeat(100_000);
      const t0 = Date.now();
      expect(earnBaseOf(hostile)).toBeNull();
      expect(stripEarnBase(hostile)).toBe(hostile);
      expect(Date.now() - t0).toBeLessThan(1000);
    }
    const real = `${'\t'.repeat(100_000)} [earn-base:42]`;
    const t1 = Date.now();
    expect(earnBaseOf(real)).toBe(42);
    expect(stripEarnBase(real)).toBe('\t'.repeat(100_000));
    expect(Date.now() - t1).toBeLessThan(1000);
  });

  it('a broken tag is left alone and a later good tag is still found', () => {
    expect(earnBaseOf('x [earn-base:] y')).toBeNull();
    expect(earnBaseOf('x [earn-base:12 y')).toBeNull();
    expect(earnBaseOf('[earn-base:x] [earn-base:7]')).toBe(7);
    expect(stripEarnBase('a [earn-base:7] b')).toBe('a b');
  });
});

// The readers themselves are pinned behaviourally in loyalty-ledger-reads-no-earn-base.test.ts (every public read method on a
// tagged row); here only: no file outside the helper hard-codes the tag text.
describe('the tag text lives in the shared helper only', () => {
  const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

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
