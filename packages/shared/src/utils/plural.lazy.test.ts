// LAZY-LOAD-COST-STANDARD-1221: plural rules are built on first use, never at import (~3 ms of a Worker's startup CPU).
import { afterEach, describe, expect, it, vi } from 'vitest';

const RealPluralRules = Intl.PluralRules;
let built: string[] = [];

afterEach(() => {
  Intl.PluralRules = RealPluralRules;
  vi.resetModules();
});

describe('plural rules', () => {
  it('import builds no Intl.PluralRules; each language builds once on first use', async () => {
    built = [];
    class Counting extends RealPluralRules {
      constructor(locales?: string | string[], options?: Intl.PluralRulesOptions) {
        super(locales, options);
        built.push(String(locales));
      }
    }
    Intl.PluralRules = Counting as unknown as typeof Intl.PluralRules;
    const { plural, ITEMS, countText } = await import('./plural');
    expect(built).toEqual([]);
    const forms = { one: '{n} item', other: '{n} items' };
    expect(plural('en', 1, forms)).toBe('1 item');
    expect(plural('en', 3, forms)).toBe('3 items');
    expect(built).toEqual(['en']);
    expect(countText('ar', 2, ITEMS)).toBe(ITEMS.ar.two!.replace('{n}', '2'));
    countText('ar', 11, ITEMS);
    expect(built).toEqual(['en', 'ar']);
  });
});
