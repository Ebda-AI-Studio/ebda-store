import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs build helper
import { check, growth } from '../../scripts/ci/baseline-shrink-check.mjs';

describe('baseline-shrink-check (RATCHET-ADDONLY-1: the nightly job only removes entries)', () => {
  it('removing entries is a shrink', () => {
    expect(growth({ ids: ['a', 'b'] }, { ids: ['a'] })).toEqual([]);
    expect(growth({ f: { n: 3 } }, { f: { n: 2 } })).toEqual([]);
    expect(growth({ f: { n: 3 }, g: { n: 1 } }, { f: { n: 3 } })).toEqual([]);
  });
  it('a new id, key or a higher count is growth (mutation proof: the check can fail)', () => {
    expect(growth({ ids: ['a'] }, { ids: ['a', 'b'] })).toHaveLength(1);
    expect(growth({ f: 1 }, { f: 1, g: 1 })).toHaveLength(1);
    expect(growth({ f: { n: 1 } }, { f: { n: 2 } })).toHaveLength(1);
  });
  it('only known baseline files may change, and each must exist at HEAD', () => {
    const head = () => '{"ids":["a"]}';
    expect(check(['.pr-quality-baseline.json'], head, () => '{"ids":[]}')).toEqual([]);
    expect(check(['src/app.ts'], head, () => '{}')).toHaveLength(1);
    expect(
      check(
        ['capabilities/baselines/new.json'],
        () => {
          throw new Error('x');
        },
        () => '{}'
      )
    ).toHaveLength(1);
    expect(
      check(['capabilities/baselines/help.json'], head, () => '{"ids":["a","z"]}')
    ).toHaveLength(1);
  });
});
