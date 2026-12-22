/**
 * COMPANY-INFO-1222 (Ahmad, 2026-12-22): "Founded" is the year only, on the pages and in the page data, Arabic and English.
 * A full date must not come back, either as the value or typed into a page.
 */
import { describe, expect, it } from 'vitest';
import { allPages } from '../../apps/company/src/render';
import { jsonLd, pageJsonLd, studioJsonLd, whatsappJsonLd } from '../../apps/marketing/src/lib/seo';
import { BRAND } from '../../packages/shared/src/brand';

const foundingDates = (text: string) =>
  [...text.matchAll(/"foundingDate":"([^"]*)"/g)].map(m => m[1]);
const foundedRows = (html: string) =>
  [...html.matchAll(/<dt>(?:Founded|تأسست)<\/dt><dd[^>]*>([^<]*)<\/dd>/g)].map(m => m[1]);

describe('the founding date is the year only', () => {
  it('BRAND holds a year', () => {
    expect(BRAND.company.foundedOn).toBe('2026');
  });

  it('company site: every page data block and the About row, ar and en', () => {
    const html = allPages()
      .map(p => p.html)
      .join('\n');
    const dates = foundingDates(html);
    expect(dates.length).toBeGreaterThan(0);
    expect(new Set(dates)).toEqual(new Set(['2026']));
    expect(foundedRows(html)).toEqual(['2026', '2026']);
  });

  it('ebda.app page data, ar and en', () => {
    for (const lang of ['ar', 'en'] as const) {
      const dates = foundingDates(
        JSON.stringify([
          studioJsonLd(lang),
          jsonLd(lang),
          whatsappJsonLd(lang, []),
          pageJsonLd(lang, 'about', 't', 'd'),
        ])
      );
      expect(dates.length).toBeGreaterThanOrEqual(3);
      expect(new Set(dates)).toEqual(new Set(['2026']));
    }
  });
});
