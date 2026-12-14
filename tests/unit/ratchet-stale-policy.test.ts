/**
 * Ruling RATCHET-ADDONLY-1: a ratchet fails a PR only on GROWTH; a stale entry is a notice unless RATCHET_STRICT_STALE=1
 * (the nightly baseline-shrink job). Each case proves (a) growth still fails, (b) stale passes by default, (c) stale fails strict.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { judge } from '../helpers/capability-guard';
import { expectNoStale, staleIsFailure } from '../helpers/ratchet';

afterEach(() => vi.unstubAllEnvs());

describe('expectNoStale helper', () => {
  it('(b) default: stale entries are a notice', () => {
    vi.stubEnv('RATCHET_STRICT_STALE', '');
    expect(staleIsFailure()).toBe(false);
    expect(() => expectNoStale(['x'], 'h')).not.toThrow();
  });
  it('(c) strict: stale entries fail', () => {
    vi.stubEnv('RATCHET_STRICT_STALE', '1');
    expect(staleIsFailure()).toBe(true);
    expect(() => expectNoStale(['x'], 'h')).toThrow();
    expect(() => expectNoStale([], 'h')).not.toThrow();
  });
});

describe('capability baselines via judge()', () => {
  const fresh = [{ rule: 'no-such-rule', key: 'brand-new', message: 'm' }] as never;
  it('(a) growth fails in both modes', () => {
    for (const v of ['', '1']) {
      vi.stubEnv('RATCHET_STRICT_STALE', v);
      expect(judge('registry', fresh).failures.some(f => f.startsWith('new violation'))).toBe(true);
    }
  });
  it('(b) every baseline id stale (nothing violates) passes by default', () => {
    vi.stubEnv('RATCHET_STRICT_STALE', '');
    expect(judge('registry', []).failures).toEqual([]);
  });
  it('(c) the same stale ids fail when strict', () => {
    vi.stubEnv('RATCHET_STRICT_STALE', '1');
    expect(judge('registry', []).failures.every(f => f.startsWith('stale baseline id'))).toBe(true);
    expect(judge('registry', []).failures.length).toBeGreaterThan(0);
  });
});
