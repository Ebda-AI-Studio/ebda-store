// @vitest-environment jsdom
/**
 * SEARCH-MIN-2-1: a one-letter term is refused by the server on purpose; the page says to type 2 letters, not "no results".
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';

let search = '';
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(search),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/search',
}));
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children?: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('next/image', () => ({ default: () => null }));
vi.mock('../../components', () => ({
  ShopChrome: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('../../contexts/StoreContext', () => ({
  useStore: () => ({ store: { currency: 'EGP', theme: {}, look: undefined } }),
  useStoreUrl: () => (p: string) => p,
}));
vi.mock('../../contexts/LanguageContext', () => ({
  useLanguage: () => ({ language: 'ar', t: (en: string) => en }),
  translations: { Search: 'بحث' },
}));
vi.mock('../../contexts/CartContext', () => ({ useCart: () => ({ addItem: vi.fn(), items: [] }) }));
vi.mock('../../hooks/useTemplateComponents', () => ({
  useTemplateComponents: () => ({ components: null, isLoading: true }),
}));
vi.mock('../../hooks/useLocalePrice', () => ({ useLocalePrice: () => (n: number) => String(n) }));
vi.mock('../../templates/shared/section-bg', () => ({ darkLookListingBand: () => undefined }));

import { api } from '../../lib/api';
import SearchClient from './SearchClient';
import { SEARCH_TERM_EVENT } from '../../lib/search-term-state';

const TERM = 'a';
let listCalls = 0;
let answers: Array<{ products: unknown[]; meta: Record<string, unknown> }> = [];

beforeEach(() => {
  vi.stubGlobal('localStorage', {
    getItem: () => null,
    setItem: () => undefined,
    removeItem: () => undefined,
    clear: () => undefined,
    key: () => null,
    length: 0,
  });
  vi.useFakeTimers({ shouldAdvanceTime: true });
  listCalls = 0;
  search = '';
  window.history.replaceState({ ebdaSearchTerm: TERM }, '', '/search');
  sessionStorage.clear();
  api.setStoreId('11111111-1111-4111-8111-111111111111');
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const isList = String(url).includes('/public/products');
      const a = isList
        ? answers[Math.min(listCalls++, answers.length - 1)]!
        : { products: [], meta: {} };
      const body = {
        success: true,
        data: { products: a.products, facets: [], suggestions: [], categories: [], meta: a.meta },
      };
      return {
        ok: true,
        status: 200,
        json: async () => body,
        clone() {
          return this;
        },
      };
    })
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const flush = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

describe('one-letter search (SEARCH-MIN-2-1)', () => {
  it('asks for at least 2 letters instead of saying there are no results', async () => {
    answers = [{ products: [], meta: { total: 0 } }];
    const { container } = render(<SearchClient />);
    await flush(1000);
    expect(container.textContent).toContain('Type at least 2 letters to search.');
    expect(container.textContent).not.toContain('No results for');
  });
});
