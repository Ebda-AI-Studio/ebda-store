// @vitest-environment jsdom
/**
 * FLOW-OPT-1 part 9 (store#1498 review, second round on the footer seed): the visual editor's footer seed and the storefront
 * footers must be the SAME thing. This renders the REAL footers (Dahab and the base footer shared by Qamar / Souq / Jasmine / Lamma)
 * for a store that saved no footer columns and checks that the links they show are exactly the links the editor seeds
 * (`unsavedFooterColumns`), across the five templates x {no saved columns, some saved} x {Locations on/off} x {Bundles on/off}
 * x {About hidden}. A store that saved columns is never seeded.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import {
  draftChromeSchema,
  MAX_FOOTER_LINKS_PER_COLUMN,
  MAX_NAV_ITEMS,
  resolveStorefrontNavigation,
  unsavedFooterColumns,
  type StorefrontNavInput,
} from '@ebda/shared';

vi.mock('../../apps/web/src/contexts/LanguageContext', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useLanguage: () => ({
    language: 'en',
    direction: 'ltr',
    isRtl: false,
    setLanguage: () => {},
    t: (en: string) => en,
  }),
}));
vi.mock('../../apps/web/src/contexts/StoreContext', () => ({
  useStore: () => ({
    store: { id: 's1', theme: {}, template: 'qamar' },
    isPlatform: false,
    isLoading: false,
  }),
  useStoreUrl: () => (p: string) => p,
  useStoreTheme: () => ({}),
  useStoreTemplate: () => 'qamar',
  useIsPlatform: () => false,
  useStoreBranding: () => ({ name: 'Shop' }),
  useStoreContact: () => ({}),
}));
vi.mock('next/navigation', () => ({
  usePathname: () => '/',
  useRouter: () => ({ push: () => {}, replace: () => {}, prefetch: () => {} }),
  useSearchParams: () => new URLSearchParams(),
}));

const { getTemplateChrome } = await import('../../apps/web/src/templates/chrome');

afterEach(cleanup);

const TEMPLATES = ['qamar', 'souq', 'jasmine', 'lamma', 'dahab'] as const;
const NAV = [
  { label: 'Products', labelAr: 'المنتجات', href: '/products' },
  { label: 'Categories', labelAr: 'الفئات', href: '/categories' },
  { label: 'Contact', labelAr: 'تواصل معنا', href: '/contact' },
  { label: 'Journal', href: '/journal' },
  { label: 'Gifts', href: '/gifts' },
  { label: 'Sale', href: '/sale' },
  { label: 'Stores', href: '/stores' },
  { label: 'Care', href: '/care' },
];

/** The menu links a footer body shows (the footer's own `<a>`s inside the footer element, minus contact / legal / social ones). */
function footerLinks(template: string, input: StorefrontNavInput): string[] {
  const Footer = getTemplateChrome(template).Footer;
  const { container } = render(
    <Footer
      branding={{ name: 'Shop' } as never}
      contact={{} as never}
      socials={{} as never}
      navigation={resolveStorefrontNavigation(input)}
      footerLinks={undefined}
      urlPrefix=""
    />
  );
  return [...container.querySelectorAll('footer a')]
    .map(a => a.getAttribute('href') ?? '')
    .filter(h => NAV.some(n => n.href === h) || ['/about', '/bundles', '/locations'].includes(h));
}

describe('the footer seed equals what the storefront footers render', () => {
  for (const template of TEMPLATES)
    for (const locationsEnabled of [false, true])
      for (const bundles of [false, true])
        for (const aboutHidden of [false, true]) {
          const input: StorefrontNavInput = {
            navMenu: [{ label: 'About', labelAr: 'من نحن', href: '/about' }, ...NAV],
            locationsEnabled,
            enabledFeatures: bundles ? ['bundles'] : [],
            disabledCmsSlugs: aboutHidden ? ['about'] : [],
          };
          it(`${template}, locations ${locationsEnabled ? 'on' : 'off'}, bundles ${bundles ? 'on' : 'off'}, about ${aboutHidden ? 'hidden' : 'shown'}`, () => {
            const seed = unsavedFooterColumns({ ...input, template });
            expect(seed).not.toBeNull();
            // support / company are empty: the storefront shows ONE list, which the editor puts in the shop column
            expect(seed!.support).toEqual([]);
            expect(seed!.company).toEqual([]);
            expect(footerLinks(template, input)).toEqual(seed!.shop.map(l => l.href));
          });
        }

  it('Dahab shows the first 6 menu links, the other four templates show ALL of them', () => {
    const input: StorefrontNavInput = { navMenu: NAV };
    expect(unsavedFooterColumns({ ...input, template: 'dahab' })!.shop).toHaveLength(6);
    expect(unsavedFooterColumns({ ...input, template: 'qamar' })!.shop).toHaveLength(NAV.length);
  });

  it('a store that saved footer columns is never seeded', () => {
    for (const template of TEMPLATES)
      expect(
        unsavedFooterColumns({
          navMenu: NAV,
          footerLinks: { support: [{ name: 'Help', href: '/faq', enabled: true }] },
          template,
        })
      ).toBeNull();
  });

  it('a column saved but all switched off is NOT rendered, so the storefront still shows the menu and the editor seeds it', () => {
    const input = {
      navMenu: NAV,
      footerLinks: { shop: [{ name: 'Hidden', href: '/x', enabled: false }] },
      template: 'qamar',
    };
    expect(unsavedFooterColumns(input)).not.toBeNull();
    expect(footerLinks('qamar', input)).toEqual(unsavedFooterColumns(input)!.shop.map(l => l.href));
  });

  it('a full menu (12) + Bundles + Locations seeds a column the draft schema ACCEPTS, so the first edit is not refused (round 6)', () => {
    const menu = Array.from({ length: MAX_NAV_ITEMS }, (_, i) => ({
      label: `L${i}`,
      href: `/p${i}`,
    }));
    for (const template of TEMPLATES) {
      const seed = unsavedFooterColumns({
        navMenu: menu,
        template,
        locationsEnabled: true,
        enabledFeatures: ['bundles'],
      })!;
      // base footers render all 14, Dahab its first 6: either way one column holds what the footer shows
      expect(seed.shop.length).toBe(template === 'dahab' ? 6 : MAX_NAV_ITEMS + 2);
      expect(seed.overflow).toBe(0);
      const doc = {
        footerLinks: { shop: seed.shop.map(l => ({ ...l, enabled: true })) },
      };
      expect(draftChromeSchema.safeParse(doc).success, template).toBe(true);
    }
    expect(MAX_FOOTER_LINKS_PER_COLUMN).toBe(MAX_NAV_ITEMS + 2);
  });
  it('a menu longer than a column (15 saved by the classic editor) is cut to one column and the overflow is counted, never an invalid doc', () => {
    const menu = Array.from({ length: 15 }, (_, i) => ({ label: `L${i}`, href: `/p${i}` }));
    const seed = unsavedFooterColumns({
      navMenu: menu,
      template: 'qamar',
      locationsEnabled: true,
      enabledFeatures: ['bundles'],
    })!;
    expect(seed.shop).toHaveLength(MAX_FOOTER_LINKS_PER_COLUMN);
    expect(seed.overflow).toBe(15 + 2 - MAX_FOOTER_LINKS_PER_COLUMN);
    const doc = { footerLinks: { shop: seed.shop.map(l => ({ ...l, enabled: true })) } };
    expect(draftChromeSchema.safeParse(doc).success).toBe(true);
  });

  it('with no menu saved both use the default four', () => {
    expect(unsavedFooterColumns({ template: 'qamar' })!.shop.map(l => l.href)).toEqual([
      '/products',
      '/categories',
      '/about',
      '/contact',
    ]);
  });
});
