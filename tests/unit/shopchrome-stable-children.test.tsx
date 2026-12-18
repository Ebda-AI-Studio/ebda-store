// @vitest-environment jsdom
/**
 * SEO-1 (P14): the page body (`children`) keeps the SAME DOM node (a rebuilt body replaced the product <img> after
 * hydration: a late LCP candidate and a layout shift). The template chunk no longer gates the chrome: the header and
 * footer resolve synchronously (templates/chrome.ts), so there is no placeholder switch any more.
 */
import { describe, it, expect, vi } from 'vitest';
import { render, act } from '@testing-library/react';
import React from 'react';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => '/',
}));
vi.mock('@web/contexts/StoreContext', () => ({
  useStore: () => ({
    store: {
      theme: {},
      settings: {},
      announcementBar: { enabled: true, text: 'sale' },
      enabledFeatures: [],
    },
    layout: undefined,
    draftSettings: undefined,
  }),
  useStoreBranding: () => ({}),
  useStoreContact: () => ({ socialLinks: {} }),
  useStoreUrl: () => (p: string) => p,
}));
vi.mock('@web/contexts/LanguageContext', () => ({ useLanguage: () => ({ language: 'ar' }) }));
vi.mock('@web/contexts/CartContext', () => ({ useCart: () => ({ itemCount: 0 }) }));
vi.mock('@web/templates/chrome', () => ({
  getTemplateChrome: () => ({
    Header: () => <header data-testid="hdr" />,
    Footer: () => <footer data-testid="ftr" />,
    AnnouncementBar: () => <div data-testid="ann" />,
  }),
}));
vi.mock('@web/templates/shared/BottomTabBar', () => ({ BottomTabBar: () => null }));
vi.mock('@web/templates/shared/FloatingWidget', () => ({ FloatingWidget: () => null }));
vi.mock('@web/components/StickyHeaderOffset', () => ({ StickyHeaderOffset: () => null }));
vi.mock('@web/components/commerce/StickyBrowseCartBar', () => ({
  StickyBrowseCartBar: () => null,
}));

import { ShopChrome } from '../../apps/web/src/components/ShopChrome';

describe('ShopChrome: header and footer are there at the first render, children stay put', () => {
  it('renders header and footer at once and keeps the same DOM node of the page body on re-render', () => {
    const tree = (
      <ShopChrome>
        <img data-testid="hero" alt="" />
      </ShopChrome>
    );
    const { getByTestId, rerender } = render(tree);
    expect(getByTestId('hdr')).not.toBeNull();
    expect(getByTestId('ftr')).not.toBeNull();
    const before = getByTestId('hero');
    rerender(tree);
    act(() => {});
    expect(getByTestId('hero')).toBe(before);
  });
});
