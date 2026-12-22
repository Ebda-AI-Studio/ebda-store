/**
 * LAZY-LOAD-COST-STANDARD-1221: a time-zone Intl.DateTimeFormat built at import costs ~20 ms of the API Worker's startup (measured
 * in the startup CPU profile). These two services build theirs on first use.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const RealDateTimeFormat = Intl.DateTimeFormat;
const stacks: string[] = [];
/** Cairo formatters built by code in this file (the shared package builds its own at import; that one is its own fix). */
const builtBy = (file: string) => stacks.filter(s => s.includes(file)).length;

/** Count every Africa/Cairo formatter built from here on (a subclass, so `new` still returns a real formatter). */
function countCairoBuilds() {
  stacks.length = 0;
  class Counting extends RealDateTimeFormat {
    constructor(locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) {
      super(locales, options);
      if (options?.timeZone === 'Africa/Cairo') stacks.push(new Error().stack ?? '');
    }
  }
  Intl.DateTimeFormat = Counting as unknown as typeof Intl.DateTimeFormat;
}

afterEach(() => {
  Intl.DateTimeFormat = RealDateTimeFormat;
  vi.resetModules();
});

describe('Cairo date formatters are built on first use, not at import', () => {
  it('weekly-summary: nothing at import, one build on first use, reused after', async () => {
    countCairoBuilds();
    const mod = await import('../../apps/api/src/services/weekly-summary.service');
    expect(builtBy('weekly-summary.service')).toBe(0);
    expect(mod.cairoWeekKey(new Date('2026-12-21T10:00:00Z'))).toBe('2026-W52');
    expect(builtBy('weekly-summary.service')).toBe(1);
    mod.cairoWeekKey(new Date('2026-12-22T10:00:00Z'));
    expect(builtBy('weekly-summary.service')).toBe(1);
  });

  it('fiscal-document-list: nothing at import, one build on first use, reused after', async () => {
    countCairoBuilds();
    const mod = await import('../../apps/api/src/services/fiscal-document-list');
    expect(builtBy('fiscal-document-list')).toBe(0);
    const p = mod.defaultPeriod(new Date('2026-12-21T10:00:00Z'));
    // the first instant of December in Cairo (UTC+2 in winter)
    expect(p.from.toISOString()).toBe('2026-11-30T22:00:00.000Z');
    expect(builtBy('fiscal-document-list')).toBe(1);
    mod.defaultPeriod(new Date('2026-12-22T10:00:00Z'));
    expect(builtBy('fiscal-document-list')).toBe(1);
  });
});
