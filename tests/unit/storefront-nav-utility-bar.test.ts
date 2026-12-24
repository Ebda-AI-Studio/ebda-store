/**
 * Register row 4025: a Locations link placed only in the top utility bar removes the automatic Locations menu entry only when
 * shoppers can see it there. A link the bar does not draw (bar off, link off, no label) must not leave them with none.
 */
import { describe, expect, it } from 'vitest';
import { resolveStorefrontNavigation, unsavedFooterColumns } from '@ebda/shared';

const link = { label: 'Our branches', href: '/locations' };
const count = (hrefs: string[]) => hrefs.filter(href => href === '/locations').length;
const menu = (utilityBar: unknown, over: object = {}) =>
  count(
    resolveStorefrontNavigation({ locationsEnabled: true, utilityBar, ...over }).map(i => i.href)
  );

describe('a Locations link placed only in the utility bar', () => {
  it('stands in for the automatic menu entry while the bar draws it', () => {
    expect(menu({ enabled: true, links: [link] })).toBe(0);
    const seed = unsavedFooterColumns({
      locationsEnabled: true,
      utilityBar: { links: [link] },
      template: 'qamar',
    });
    expect(count(seed!.shop.map(l => l.href))).toBe(0);
  });

  it('keeps the automatic entry while the bar does not draw it', () => {
    expect(menu({ enabled: false, links: [link] })).toBe(1);
    expect(menu({ enabled: true, links: [{ ...link, enabled: false }] })).toBe(1);
    expect(menu({ enabled: true, links: [{ ...link, label: ' ' }] })).toBe(1);
  });

  it('adds nothing while the store has Locations off', () => {
    expect(menu({ links: [link] }, { locationsEnabled: false })).toBe(0);
  });

  it('still respects a link placed in a footer column', () => {
    const footerLinks = { shop: [{ name: 'Our branches', href: '/locations' }] };
    expect(menu({ enabled: false, links: [link] }, { footerLinks })).toBe(0);
  });
});
