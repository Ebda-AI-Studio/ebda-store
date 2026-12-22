// @vitest-environment jsdom
/**
 * Ruling SEARCH-DEGRADED-1: the meaning half of a search can miss its time on a cold start; the server answers the keyword half
 * and flags `meta.degraded`. An EMPTY degraded list is not "no results": the page asks once more. A genuine empty answer is
 * not asked twice. Fetch is stubbed; nothing leaves the process.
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

const TERM = 'ring for anniversary';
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

describe('an empty degraded search answer is asked again once', () => {
  it('degraded and empty: one more request, then the answer is used', async () => {
    answers = [
      { products: [], meta: { total: 0, degraded: true } },
      { products: [], meta: { total: 0, ranked: true } },
    ];
    render(<SearchClient />);
    await flush(500);
    expect(listCalls).toBe(1);
    await flush(2000);
    expect(listCalls).toBe(2);
    await flush(5000);
    expect(listCalls).toBe(2); // never a third
  });

  it('a genuine empty answer (not degraded) is not asked twice', async () => {
    answers = [{ products: [], meta: { total: 0, ranked: true } }];
    render(<SearchClient />);
    await flush(4000);
    expect(listCalls).toBe(1);
  });

  it('still degraded and empty on the second answer: "try again", not "no results", no third ask', async () => {
    answers = [{ products: [], meta: { total: 0, degraded: true } }];
    const view = render(<SearchClient />);
    await flush(8000);
    expect(listCalls).toBe(2);
    expect(view.container.querySelector('[role="alert"]')).not.toBeNull();
    expect(view.container.textContent).not.toContain('No results');
  });

  it('a real empty second answer is shown as "no results", without an error', async () => {
    answers = [
      { products: [], meta: { total: 0, degraded: true } },
      { products: [], meta: { total: 0, ranked: true } },
    ];
    const view = render(<SearchClient />);
    await flush(8000);
    expect(view.container.textContent).toContain('No results');
    expect(view.container.querySelector('[role="alert"]')).toBeNull();
  });

  it('a first answer with results is kept: it is not asked again, so nothing can replace it', async () => {
    const item = { id: 'a', name: 'a', nameAr: 'a', slug: 'a', price: 1, images: [] };
    answers = [{ products: [{ ...item, categories: [] }], meta: { total: 1, degraded: true } }];
    const view = render(<SearchClient />);
    await flush(30_000);
    expect(listCalls).toBe(1);
    expect(view.container.textContent).toContain('1 result');
    expect(view.container.querySelector('[role="alert"]')).toBeNull();
  });
});

describe('an empty degraded answer is never shown as "no results" before the second ask answers (row 3827)', () => {
  /** The list answers after `delays[n]` ms, always empty and degraded: the AI service is down. */
  const down = (delays: number[]) => {
    const list = vi.fn();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const isList = String(url).includes('/public/products');
        if (isList) {
          const n = list.mock.calls.length;
          list();
          await new Promise(r => setTimeout(r, delays[n] ?? 0));
        }
        const data = { products: [], facets: [], suggestions: [], categories: [] };
        const meta = isList ? { total: 0, degraded: true } : {};
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: { ...data, meta } }),
          clone() {
            return this;
          },
        };
      })
    );
    return list;
  };
  const isBusy = (c: HTMLElement) => c.querySelector('.animate-pulse, [aria-busy="true"]') !== null;

  it.each([
    ['a quick', 400],
    ['a slow', 2000],
  ])('%s first answer: still searching until the second one is in', async (_, first) => {
    const list = down([first, 6000]);
    const view = render(<SearchClient />);
    await flush(first + 1000);
    expect(list).toHaveBeenCalledTimes(2);
    await flush(4000);
    expect(isBusy(view.container)).toBe(true);
    expect(view.container.textContent).not.toContain('No results');
    await flush(3000);
    expect(isBusy(view.container)).toBe(false);
    expect(list).toHaveBeenCalledTimes(2); // never a third
  });

  const alertOf = (c: HTMLElement) => c.querySelector('[role="alert"]');

  it('a second ask that never answers ends at 8 seconds with "try again", not "no results"', async () => {
    down([400, 60_000]);
    const view = render(<SearchClient />);
    await flush(8500);
    expect(isBusy(view.container)).toBe(true);
    await flush(800);
    expect(isBusy(view.container)).toBe(false);
    expect(alertOf(view.container)).not.toBeNull();
    expect(view.container.textContent).not.toContain('No results');
  });

  /** List ask `n` (from 1) fails when `fails(n)`; the others answer empty and degraded. */
  const failing = (fails: (n: number) => boolean) => {
    let asks = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const isList = String(url).includes('/public/products');
        if (isList && fails(++asks)) throw new TypeError('Failed to fetch');
        const data = { products: [], facets: [], suggestions: [], categories: [] };
        const meta = isList ? { total: 0, degraded: true } : {};
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: { ...data, meta } }),
          clone() {
            return this;
          },
        };
      })
    );
  };

  it.each([
    ['second', (n: number) => n > 1],
    ['first', () => true],
  ])('a %s ask that fails shows "try again", not "no results"', async (_, fails) => {
    failing(fails);
    const view = render(<SearchClient />);
    await flush(30_000);
    expect(alertOf(view.container)).not.toBeNull();
    expect(view.container.textContent).not.toContain('No results');
  });
});

describe('an older search never replaces a newer one (F1)', () => {
  const product = (n: string) => ({
    id: n,
    name: n,
    nameAr: n,
    slug: n,
    price: 100,
    images: [],
    categories: [],
  });
  const searchFor = async (term: string) => {
    await act(async () => {
      window.history.replaceState({ ebdaSearchTerm: term }, '', '/search');
      window.dispatchEvent(new Event(SEARCH_TERM_EVENT));
    });
  };
  const termOf = (init?: RequestInit) =>
    decodeURIComponent(new Headers(init?.headers).get('x-search-query') ?? '');
  const reply = (products: unknown[], meta: Record<string, unknown> = {}) => ({
    ok: true,
    status: 200,
    json: async () => ({
      success: true,
      data: { products, facets: [], suggestions: [], categories: [], meta },
    }),
    clone() {
      return this;
    },
  });

  it('a new search typed during the retry wait keeps ITS results when the old retry would land', async () => {
    const asked: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (!String(url).includes('/public/products')) return reply([]);
        const term = termOf(init);
        asked.push(term);
        if (term === TERM) {
          return asked.filter(x => x === TERM).length === 1
            ? reply([], { degraded: true })
            : reply([product('OLD1'), product('OLD2'), product('OLD3')]);
        }
        return reply([product('NEWRESULT')]);
      })
    );
    const view = render(<SearchClient />);
    await flush(300);
    await searchFor('shoes');
    await flush(300);
    expect(view.container.textContent).toContain('1 result');
    await flush(3000);
    // the old search does not even ask again, and nothing of it reaches the screen
    expect(asked).toEqual([TERM, 'shoes']);
    expect(view.container.textContent).toContain('1 result');
    expect(view.container.textContent).not.toContain('OLD1');
  });

  it('a slow old answer arriving after a newer one is dropped', async () => {
    let releaseOld!: () => void;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (!String(url).includes('/public/products')) return reply([]);
        if (termOf(init) === TERM) {
          await new Promise<void>(r => (releaseOld = r));
          return reply([product('OLD1'), product('OLD2'), product('OLD3')]);
        }
        return reply([product('NEWRESULT')]);
      })
    );
    const view = render(<SearchClient />);
    await flush(300);
    await searchFor('shoes');
    await flush(300);
    expect(view.container.textContent).toContain('1 result');
    await act(async () => {
      releaseOld();
    });
    await flush(300);
    expect(view.container.textContent).toContain('1 result');
    expect(view.container.textContent).not.toContain('OLD1');
  });
});
