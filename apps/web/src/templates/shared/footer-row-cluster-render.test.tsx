// @vitest-environment jsdom
/**
 * The base footer's top row keeps the links and the WhatsApp line together (live finding, yupaeg.com/en, desktop).
 * The row is `justify-between`; with four siblings (logo, nav, WhatsApp, social) the leftover width opened three equal
 * gaps, so WhatsApp floated away from the links. Now the nav and the WhatsApp line share ONE cluster, and the row has
 * at most three desktop children (brand, cluster, social). English and Arabic. Fails on the old four-sibling structure.
 */
import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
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

const Footer = (await import('../base/Footer')).default;

function row(isRtl: boolean): Element {
  currentIsRtl = isRtl;
  const props: FooterProps = {
    branding: { name: 'Test Store', nameAr: 'متجر تجريبي' },
    contact: { whatsapp: '01001234567', phone: '0227654321' },
    socials: { instagram: 'https://instagram.com/shop' },
    navigation: [
      { label: 'How-To Guides', labelAr: 'أدلة الاستخدام', href: '/guides' },
      { label: 'FAQ', labelAr: 'أسئلة شائعة', href: '/faq' },
    ],
  };
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(React.createElement(Footer as never, props as never));
  return host.querySelector('[data-footer-row]')!;
}

describe.each([false, true])('base footer top row (rtl: %s)', isRtl => {
  it('the nav links and the WhatsApp line share one parent cluster', () => {
    const r = row(isRtl);
    const wa = r.querySelector('[data-footer-whatsapp]')!;
    const nav = r.querySelector('nav')!;
    expect(wa).toBeTruthy();
    expect(nav).toBeTruthy();
    expect(wa.parentElement).toBe(nav.parentElement);
    expect(wa.parentElement).not.toBe(r);
    expect(wa.parentElement!.hasAttribute('data-footer-cluster')).toBe(true);
  });

  it('the row has at most three desktop children: brand, cluster, social', () => {
    const r = row(isRtl);
    const desktop = [...r.children].filter(c => !/(^|\s)md:hidden(\s|$)/.test(c.className));
    expect(desktop.length).toBeLessThanOrEqual(3);
    // the cluster sits between the brand (first) and the social icons (last)
    const idx = desktop.findIndex(c => c.hasAttribute('data-footer-cluster'));
    expect(idx).toBe(1);
  });
});
