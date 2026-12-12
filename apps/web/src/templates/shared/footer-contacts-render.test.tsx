/**
 * The footer prints every number once and WhatsApp once (G3 point 1; S-02 keeps the labelled WhatsApp line).
 * Rule with no choice of the merchant: the phone line always; the WhatsApp line (label + number) unless the
 * phone line prints the same number; the WhatsApp icon only when the line is not shown. The merchant's
 * switches (theme flags, true or false) win and the rule works around them. Both footers, English and Arabic.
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

// The same number written two ways, and a different phone.
const SAME = { phone: '+20 100 123 4567', whatsapp: '01001234567', email: 'shop@example.com' };
const OTHER = { phone: '0227654321', whatsapp: '01001234567', email: 'shop@example.com' };

interface Case {
  name: string;
  contact: FooterProps['contact'];
  theme?: Record<string, unknown>;
  /** A tel: link, the labelled WhatsApp line, and how many chat links in all (line + icon). */
  tel: boolean;
  line: boolean;
  chat: number;
}
const CASES: Case[] = [
  { name: 'same number: phone line + icon', contact: SAME, tel: true, line: false, chat: 1 },
  {
    name: 'different numbers: phone line + WhatsApp line, no icon',
    contact: OTHER,
    tel: true,
    line: true,
    chat: 1,
  },
  {
    name: 'only WhatsApp: the line, no icon',
    contact: { whatsapp: '01001234567' },
    tel: false,
    line: true,
    chat: 1,
  },
  {
    name: 'a WhatsApp link with no usable number: the icon',
    contact: { whatsapp: '123' },
    tel: false,
    line: false,
    chat: 1,
  },
  {
    name: 'no phone and no WhatsApp: neither',
    contact: { email: 'shop@example.com' },
    tel: false,
    line: false,
    chat: 0,
  },
  {
    name: 'same number, phone switched off: the line comes, the icon goes',
    contact: SAME,
    theme: { footerShowPhone: false },
    tel: false,
    line: true,
    chat: 1,
  },
  {
    name: 'same number, line switched on by hand: the line takes the icon away',
    contact: SAME,
    theme: { footerShowWhatsapp: true },
    tel: true,
    line: true,
    chat: 1,
  },
  {
    name: 'different numbers, line switched off: the icon',
    contact: OTHER,
    theme: { footerShowWhatsapp: false },
    tel: true,
    line: false,
    chat: 1,
  },
  {
    name: 'different numbers, icon switched on by hand: beside the line',
    contact: OTHER,
    theme: { footerIconWhatsapp: true },
    tel: true,
    line: true,
    chat: 2,
  },
  {
    name: 'same number, icon switched off by hand: stays off',
    contact: SAME,
    theme: { footerIconWhatsapp: false },
    tel: true,
    line: false,
    chat: 0,
  },
  {
    name: 'phone, line and icon all switched off: nothing is forced back on',
    contact: SAME,
    theme: { footerShowPhone: false, footerShowWhatsapp: false, footerIconWhatsapp: false },
    tel: false,
    line: false,
    chat: 0,
  },
  {
    name: 'different numbers, phone switched off: the line only',
    contact: OTHER,
    theme: { footerShowPhone: false },
    tel: false,
    line: true,
    chat: 1,
  },
];

describe.each(FOOTERS)('footer contacts (%s)', (_name, Footer) => {
  for (const isRtl of [false, true]) {
    it.each(CASES)(`${isRtl ? 'ar' : 'en'}: $name`, c => {
      const html = render(Footer, { contact: c.contact, theme: theme(c.theme ?? {}) }, isRtl);
      expect(html.includes('href="tel:'), 'tel').toBe(c.tel);
      expect(html.includes('data-footer-whatsapp'), 'line').toBe(c.line);
      expect(count(html, 'href="https://wa.me/'), 'chat links').toBe(c.chat);
    });
  }

  it('email can be switched off, the others stay', () => {
    expect(render(Footer, { contact: SAME })).toContain('href="mailto:shop@example.com"');
    const off = render(Footer, { contact: SAME, theme: theme({ footerShowEmail: false }) });
    expect(off).not.toContain('mailto:');
    expect(off).toContain('href="tel:');
  });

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
});
