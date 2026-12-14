// @vitest-environment jsdom
/**
 * Ruling LEGAL-FINAL-1130: through the REAL CmsPageContent (fetch stubbed), a merchant-authored privacy page is shown
 * as written (the platform default text is not mixed in) and a merchant-disabled page (410) shows "Page unavailable".
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import React from 'react';
import { render, cleanup, waitFor } from '@testing-library/react';

vi.mock('next/image', () => ({ default: () => null }));
vi.mock('../../components', async () => ({
  ShopChrome: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  CmsPageContent: (
    await vi.importActual<typeof import('../../components/CmsPageContent')>(
      '../../components/CmsPageContent'
    )
  ).CmsPageContent,
}));
vi.mock('../../contexts/StoreContext', () => ({
  useStore: () => ({ store: { id: 'store-1' } }),
  useStoreContact: () => ({ email: 'shop@example.com' }),
}));
vi.mock('../../contexts/LanguageContext', () => ({
  useLanguage: () => ({ language: 'en', t: (en: string) => en }),
}));

import PrivacyClient from './PrivacyClient';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const stubFetch = (status: number, body: unknown) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ status, ok: status < 400, json: async () => body }))
  );

describe('default Privacy vs merchant-authored page', () => {
  it('a merchant-authored page replaces the default entirely', async () => {
    stubFetch(200, {
      data: {
        page: {
          id: 'p',
          storeId: 'store-1',
          slug: 'privacy',
          contentHtml: '<p>OUR OWN POLICY</p>',
        },
      },
    });
    const { container } = render(<PrivacyClient />);
    await waitFor(() => expect(container.textContent).toContain('OUR OWN POLICY'));
    expect(container.textContent).not.toContain('Cloudflare');
    expect(container.textContent).not.toContain('PostHog');
  });

  it('a page the merchant turned off shows "Page unavailable", never the default', async () => {
    stubFetch(410, {});
    const { container } = render(<PrivacyClient />);
    await waitFor(() => expect(container.textContent).toContain('Page unavailable'));
    expect(container.textContent).not.toContain('Cloudflare');
  });

  it('no merchant page (404): the corrected default shows', async () => {
    stubFetch(404, {});
    const { container } = render(<PrivacyClient />);
    await waitFor(() => expect(container.textContent).toContain('Cloudflare'));
    expect(container.textContent).not.toMatch(/Neon|Frankfurt/);
  });
});
