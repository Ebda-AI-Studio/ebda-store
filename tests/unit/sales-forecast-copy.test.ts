/** The sales forecast card: counted nouns agree in Arabic (1, 2, 3-10, 11+) and English, with Western digits. */
import { describe, it, expect } from 'vitest';
import { IntlMessageFormat } from 'intl-messageformat';
import en from '../../apps/admin/src/i18n/messages/en.json';
import ar from '../../apps/admin/src/i18n/messages/ar.json';

const copy = { ar: ar.insights.dashboard.forecast, en: en.insights.dashboard.forecast };
const fmt = (
  locale: 'ar' | 'en',
  key: 'inDays' | 'thinProducts' | 'needWeeks',
  values: Record<string, number>
) => new IntlMessageFormat(copy[locale][key], locale).format(values) as string;

describe('sales forecast copy', () => {
  it.each([
    [1, 'بعد يوم واحد'],
    [2, 'بعد يومين'],
    [3, 'بعد 3 أيام'],
    [10, 'بعد 10 أيام'],
    [11, 'بعد 11 يوم'],
    [23, 'بعد 23 يوم'],
  ])('Arabic days until stock runs out: %i', (days, text) => {
    expect(fmt('ar', 'inDays', { days })).toBe(text);
  });

  it.each([
    [1, 'منتج واحد مبيعاته قليلة ومش بنتوقع له.'],
    [2, 'منتجين مبيعاتهم قليلة ومش بنتوقع لهم.'],
    [3, '3 منتجات مبيعاتهم قليلة ومش بنتوقع لهم.'],
    [10, '10 منتجات مبيعاتهم قليلة ومش بنتوقع لهم.'],
    [11, '11 منتج مبيعاتهم قليلة ومش بنتوقع لهم.'],
    [100, '100 منتج مبيعاتهم قليلة ومش بنتوقع لهم.'],
  ])('Arabic products with few sales: %i', (count, text) => {
    expect(fmt('ar', 'thinProducts', { count })).toBe(text);
  });

  it('Arabic history line: no sale, 1, 5 and 20 days', () => {
    const line = (days: number) => fmt('ar', 'needWeeks', { weeks: 8, days });
    expect(line(0)).toContain('لسه مفيش أول بيعة.');
    expect(line(1)).toContain('عندك يوم واحد.');
    expect(line(5)).toContain('عندك 5 أيام.');
    expect(line(20)).toContain('عندك 20 يوم.');
  });

  it('English: singular and plural', () => {
    expect(fmt('en', 'inDays', { days: 1 })).toBe('in 1 day');
    expect(fmt('en', 'inDays', { days: 4 })).toBe('in 4 days');
    expect(fmt('en', 'thinProducts', { count: 1 })).toBe(
      '1 product has too few sales to forecast.'
    );
    expect(fmt('en', 'needWeeks', { weeks: 8, days: 0 })).toContain('You have no sale yet.');
  });
});
