/**
 * The footer shows one number ONCE (G3 point 1). A store whose phone and WhatsApp are the same number
 * printed it three times: a phone line, a labelled WhatsApp line and a WhatsApp icon, with no switch.
 *
 * Rule with no choice of the merchant: WhatsApp is the icon, the phone line shows only for a different
 * number, no number disappears. A merchant's choice (theme flags, true or false) wins over the rule.
 * Both footers (the shared base one every look but Dahab renders, and Dahab's own), English and Arabic.
 */
import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { StoreTheme } from '@ebda/shared';
import type { FooterProps } from '../types';

let currentIsRtl = false;
vi.mock('../../contexts/LanguageContext', () => ({
  useLanguage: () => ({
    isRtl: currentIsRtl,
    language: currentIsRtl ? 'ar' : 'en',
    t: (en: string, ar?: string) => (currentIsRtl ? (ar ?? en) : en),
  }),
  translations: { Branches: 'Branches' } as Record<string, string>,
}));
vi.mock('next/image', () => ({
  __esModule: true,
  default: ({ src, alt }: { src: string; alt?: string }) =>
    React.createElement('img', { src, alt }),
}));
vi.mock('next/link', () => ({
  __esModule: true,
  default: ({
    href,
    children,
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    prefetch: _prefetch,
    ...rest
  }: React.PropsWithChildren<{ href: string; prefetch?: boolean }>) =>
    React.createElement('a', { href, ...rest }, children),
}));
vi.mock('../../contexts/StoreContext', () => ({
  useStoreUrl: () => (p: string) => p,
  useStore: () => ({
    store: { id: 's1', name: 'Test Store', slug: 'x', theme: {} },
    isLoading: false,
  }),
}));
vi.mock('../../lib/api', () => ({ api: { subscribeNewsletter: vi.fn() } }));

const FOOTERS = [
  ['base', (await import('../base/Footer')).default],
  ['dahab', (await import('../dahab/Footer')).default],
] as const;

function render(
  Footer: (typeof FOOTERS)[number][1],
  p: Partial<FooterProps>,
  isRtl = false
): string {
  currentIsRtl = isRtl;
  const props: FooterProps = {
    branding: { name: 'Test Store', nameAr: 'متجر تجريبي' },
    contact: {},
    socials: {},
    navigation: [{ label: 'Shop', labelAr: 'تسوق', href: '/products' }],
    ...p,
  };
  return renderToStaticMarkup(React.createElement(Footer as never, props as never));
}

const count = (html: string, needle: string) => html.split(needle).length - 1;
const theme = (t: Record<string, unknown>) => t as unknown as StoreTheme;

// The same number written three ways.
const SAME = { phone: '+20 100 123 4567', whatsapp: '01001234567', email: 'shop@example.com' };
const OTHER = { phone: '0227654321', whatsapp: '01001234567', email: 'shop@example.com' };

describe.each(FOOTERS)('footer contacts (%s)', (_name, Footer) => {
  for (const isRtl of [false, true]) {
    const lang = isRtl ? 'ar' : 'en';

    it(`${lang}: the same number as phone and WhatsApp shows once, as the icon`, () => {
      const html = render(Footer, { contact: SAME }, isRtl);
      expect(count(html, 'wa.me/201001234567')).toBe(1);
      expect(html).not.toContain('data-footer-whatsapp');
      expect(html).not.toContain('href="tel:');
      expect(html).toContain('href="mailto:shop@example.com"');
    });

    it(`${lang}: a different phone number keeps its line next to the WhatsApp icon`, () => {
      const html = render(Footer, { contact: OTHER }, isRtl);
      expect(count(html, 'wa.me/201001234567')).toBe(1);
      expect(html).not.toContain('data-footer-whatsapp');
      expect(html).toContain('href="tel:0227654321"');
    });

    it(`${lang}: the merchant's switches win over the rule`, () => {
      // phone ON although it is the WhatsApp number
      const phoneOn = render(
        Footer,
        { contact: SAME, theme: theme({ footerShowPhone: true }) },
        isRtl
      );
      expect(phoneOn).toContain('href="tel:');
      // the labelled line ON next to the icon
      const lineOn = render(
        Footer,
        { contact: SAME, theme: theme({ footerShowWhatsapp: true }) },
        isRtl
      );
      expect(lineOn).toContain('data-footer-whatsapp');
      expect(count(lineOn, 'wa.me/201001234567')).toBe(2);
      // email OFF
      const emailOff = render(
        Footer,
        { contact: SAME, theme: theme({ footerShowEmail: false }) },
        isRtl
      );
      expect(emailOff).not.toContain('mailto:');
      // a different phone turned OFF
      const phoneOff = render(
        Footer,
        { contact: OTHER, theme: theme({ footerShowPhone: false }) },
        isRtl
      );
      expect(phoneOff).not.toContain('href="tel:');
    });

    it(`${lang}: no number disappears: the icon switched off brings the line, and the phone stays hidden`, () => {
      const html = render(
        Footer,
        { contact: SAME, theme: theme({ footerIconWhatsapp: false }) },
        isRtl
      );
      expect(count(html, 'wa.me/201001234567')).toBe(1);
      expect(html).toContain('data-footer-whatsapp');
      expect(html).not.toContain('href="tel:');
    });
  }

  it('each social icon the shop has can be switched off, the others stay', () => {
    const socials = {
      instagram: 'https://instagram.com/shop',
      facebook: 'https://facebook.com/shop',
    };
    const all = render(Footer, { contact: {}, socials });
    expect(all).toContain('instagram.com/shop');
    expect(all).toContain('facebook.com/shop');
    const off = render(Footer, {
      contact: {},
      socials,
      theme: theme({ footerIconInstagram: false }),
    });
    expect(off).not.toContain('instagram.com/shop');
    expect(off).toContain('facebook.com/shop');
  });

  it('a shop with no WhatsApp keeps its phone and email lines (no choice, no change)', () => {
    const html = render(Footer, { contact: { phone: '0227654321', email: 'shop@example.com' } });
    expect(html).toContain('href="tel:0227654321"');
    expect(html).toContain('href="mailto:shop@example.com"');
    expect(html).not.toContain('data-footer-whatsapp');
  });
});
