// @vitest-environment jsdom
/**
 * FOUND 2026-12-16 (data loss): a store with NO `settings.footerLinks` shows its main menu in the footer, but the editor seeded the
 * footer columns from hard-coded defaults (New Arrivals, Best Sellers, On Sale, Help, Company). The first edit saved that whole
 * seeded column over what the shopper saw. An unset column is now seeded from what the storefront renders.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { PageDefinition } from '@ebda/shared';

vi.mock('next-intl', () => {
  const t = Object.assign((key: string) => key, { has: () => true });
  return { useTranslations: () => t, useLocale: () => 'en' };
});

const store = vi.hoisted(() => ({ settings: {} as Record<string, unknown> }));
vi.mock('../../../../../lib/api', () => ({
  apiGet: vi.fn(async () => ({ data: { store: { settings: store.settings } } })),
  apiPut: vi.fn(),
  apiPost: vi.fn(),
}));
vi.mock('./MediaPicker', () => ({ MediaPicker: () => null }));

import { SettingsPanel } from './SettingsPanel';

const NAV = [
  { label: 'Products', labelAr: 'المنتجات', href: '/products' },
  { label: 'Categories', labelAr: 'الفئات', href: '/categories' },
  { label: 'Contact', labelAr: 'تواصل معنا', href: '/contact' },
  { label: 'Bundles', labelAr: 'الباقات', href: '/bundles' },
];

const doc: PageDefinition = {
  schemaVersion: 1,
  pageKey: 'home',
  sectionGroups: { header: [], footer: [{ id: 'footer', type: 'footer', settings: {} }] },
  sections: [],
  siteSettings: {},
};

afterEach(cleanup);

function renderFooter() {
  const onChange = vi.fn();
  render(
    <SettingsPanel
      storeId="store-1"
      doc={doc}
      selection={{ sectionId: 'footer' }}
      viewport="desktop"
      theme={undefined}
      errors={[]}
      dispatch={() => null}
      chromeEdit={{ chrome: undefined, liveVersion: 1, onChange }}
    />
  );
  return onChange;
}

describe('footer content seed', () => {
  it('no footerLinks: the shop column shows the live menu, and an edit keeps all of it', async () => {
    store.settings = { navMenu: NAV };
    const onChange = renderFooter();
    expect(
      ((await screen.findByTestId('chrome-footer-shop-label-3')) as HTMLInputElement).value
    ).toBe('Bundles');
    fireEvent.change(screen.getByTestId('chrome-footer-shop-label-0'), {
      target: { value: 'All' },
    });
    const patch = onChange.mock.lastCall?.[0] as {
      footerLinks: Record<string, Array<{ name: string; href: string }>>;
    };
    expect(Object.keys(patch.footerLinks)).toEqual(['shop']);
    expect(patch.footerLinks.shop.map(l => [l.name, l.href])).toEqual([
      ['All', '/products'],
      ['Categories', '/categories'],
      ['Contact', '/contact'],
      ['Bundles', '/bundles'],
    ]);
  });

  it('no footerLinks: support and company start empty (no phantom Help/Company links)', async () => {
    store.settings = { navMenu: NAV };
    renderFooter();
    await screen.findByTestId('chrome-footer-shop-label-0');
    expect(screen.queryByTestId('chrome-footer-support-label-0')).toBeNull();
    expect(screen.queryByTestId('chrome-footer-company-label-0')).toBeNull();
  });

  it('adding a link to ANOTHER column first still commits the shop column as shown (it is not lost)', async () => {
    store.settings = { navMenu: NAV };
    const onChange = renderFooter();
    fireEvent.click(await screen.findByTestId('chrome-footer-support-add'));
    const patch = onChange.mock.lastCall?.[0] as {
      footerLinks: Record<string, Array<{ name: string; href: string }>>;
    };
    expect(Object.keys(patch.footerLinks).sort()).toEqual(['shop', 'support']);
    expect(patch.footerLinks.shop.map(l => l.name)).toEqual([
      'Products',
      'Categories',
      'Contact',
      'Bundles',
    ]);
  });

  it('a store with ANY saved column is never seeded: its empty shop column stays empty (review of store#1498)', async () => {
    store.settings = {
      navMenu: NAV,
      footerLinks: { support: [{ name: 'Help', href: '/faq', enabled: true }] },
    };
    const onChange = renderFooter();
    expect(
      ((await screen.findByTestId('chrome-footer-support-label-0')) as HTMLInputElement).value
    ).toBe('Help');
    expect(screen.queryByTestId('chrome-footer-shop-label-0')).toBeNull();
    expect(screen.queryByTestId('chrome-footer-from-menu')).toBeNull();
    fireEvent.click(screen.getByTestId('chrome-footer-company-add'));
    const patch = onChange.mock.lastCall?.[0] as { footerLinks: Record<string, unknown> };
    expect(Object.keys(patch.footerLinks)).toEqual(['company']); // nothing written into the shop column
  });

  it('a stored column is shown as stored, never replaced by the menu', async () => {
    store.settings = {
      navMenu: NAV,
      footerLinks: { shop: [{ name: 'Mine', href: '/mine', enabled: true }] },
    };
    renderFooter();
    expect(
      ((await screen.findByTestId('chrome-footer-shop-label-0')) as HTMLInputElement).value
    ).toBe('Mine');
    expect(screen.queryByTestId('chrome-footer-shop-label-1')).toBeNull();
  });
});
