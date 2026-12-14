import { describe, expect, it } from 'vitest';
import { withoutHiddenAbout } from './hidden-page-nav';

const nav = [
  { label: 'Products', labelAr: 'المنتجات', href: '/amelia/products' },
  { label: 'About', labelAr: 'من نحن', href: '/amelia/about' },
  { label: 'Our story', href: '/amelia/pages/about' },
  { label: 'Contact', labelAr: 'تواصل معنا', href: '/amelia/contact' },
];

describe('About leaves the main menu while the page is hidden (3413)', () => {
  it('drops only the store /about link when about is in disabledCmsSlugs', () => {
    const out = withoutHiddenAbout(nav, '/amelia/about', ['about']);
    expect(out.map(n => n.label)).toEqual(['Products', 'Our story', 'Contact']);
  });
  it('a trailing slash or query still matches', () => {
    const out = withoutHiddenAbout(
      [{ label: 'About', href: '/amelia/about/?x=1' }, ...nav.slice(0, 1)],
      '/amelia/about',
      ['privacy', 'about']
    );
    expect(out.map(n => n.label)).toEqual(['Products']);
  });
  it('a written About page (not in the list) or an unknown list keeps the menu', () => {
    expect(withoutHiddenAbout(nav, '/amelia/about', [])).toBe(nav);
    expect(withoutHiddenAbout(nav, '/amelia/about', ['privacy'])).toBe(nav);
    expect(withoutHiddenAbout(nav, '/amelia/about', undefined)).toBe(nav);
  });
});
