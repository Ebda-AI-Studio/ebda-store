// @vitest-environment jsdom
/** Filters, sort and pages on the product list: an older answer never overwrites a newer one. */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

const api = vi.hoisted(() => ({
  getProducts: vi.fn(),
  getCategories: vi.fn(async () => ({ success: true, data: { categories: [] } })),
  getPublicTags: vi.fn(async () => ({ data: { tags: [] } })),
}));
vi.mock('@/lib/api', () => ({ api }));

vi.mock('@ebda/ui', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useToast: () => ({ warning: vi.fn() }),
}));

const params = new URLSearchParams();
vi.mock('next/navigation', () => ({
  useSearchParams: () => params,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/products',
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
const store = { id: 's', slug: 's', currency: 'EGP', theme: {}, template: 'base' };
vi.mock('../../contexts/StoreContext', () => ({
  useStore: () => ({ store }),
  useStoreUrl: () => (p: string) => p,
}));
vi.mock('../../contexts/LanguageContext', () => ({
  useLanguage: () => ({ language: 'en', t: (en: string) => en }),
  translations: {},
}));
vi.mock('../../contexts/CartContext', () => ({ useCart: () => ({ addItem: vi.fn(), items: [] }) }));
vi.mock('../../hooks/useTemplateComponents', () => ({
  useTemplateComponents: () => ({ templateId: 'base', components: null, isLoading: false }),
}));
vi.mock('../../templates/shared/StorefrontProductCard', () => ({
  StorefrontProductCard: ({ product }: { product: { name: string } }) => <p>{product.name}</p>,
}));
// The sidebar is the sort control here.
vi.mock('./ProductsFilterSidebar', () => ({
  ProductsFilterSidebar: ({ onSortChange }: { onSortChange: (v: string) => void }) => (
    <>
      <button onClick={() => onSortChange('price-asc')}>cheapest</button>
      <button onClick={() => onSortChange('price-desc')}>dearest</button>
    </>
  ),
}));

import ProductsClient from './ProductsClient';

const answer = (name: string) => ({
  success: true,
  data: {
    products: [{ id: name, name, slug: name, price: 100, images: [], categories: [] }],
    meta: { total: 1, page: 1, limit: 96, totalPages: 1 },
    facets: [],
  },
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('product list', () => {
  it('keeps the newest sort when the older answer arrives last', async () => {
    let answerOld: (v: unknown) => void = () => {};
    api.getProducts
      .mockResolvedValueOnce(answer('first'))
      .mockImplementationOnce(() => new Promise(resolve => (answerOld = resolve)))
      .mockResolvedValue(answer('dearest-first'));
    await act(async () => {
      render(<ProductsClient />);
    });
    await act(async () => {
      fireEvent.click(screen.getByText('cheapest'));
    });
    await act(async () => {
      fireEvent.click(screen.getByText('dearest'));
    });
    expect(screen.getByText('dearest-first')).toBeTruthy();

    await act(async () => {
      answerOld(answer('cheapest-first'));
    });
    expect(screen.queryByText('cheapest-first')).toBeNull();
    expect(screen.getByText('dearest-first')).toBeTruthy();
  });
});
