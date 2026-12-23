// @vitest-environment jsdom
/** "Shop this look": the add carries the chosen options, so the line shows them before the server answers. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import type { Product } from '@/lib/api';

const addItem = vi.hoisted(() => vi.fn(async () => true));
vi.mock('../../../../contexts/CartContext', () => ({ useCart: () => ({ addItem }) }));
vi.mock('../../../../contexts/StoreContext', () => ({
  useStore: () => ({ store: { id: 's1', theme: {} }, layout: undefined }),
  useStoreUrl: () => (p: string) => p,
}));
vi.mock('../../../../contexts/LanguageContext', () => ({
  useLanguage: () => ({ language: 'en', t: (en: string) => en }),
}));
vi.mock('../../../../hooks/useLocalePrice', () => ({ useLocalePrice: () => String }));
vi.mock('../../../../lib/buyer-card-prices', () => ({ useBuyerCardPrice: () => undefined }));
vi.mock('../../../../components', () => ({
  ShopChrome: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock('../../../../components/Breadcrumbs', () => ({ Breadcrumbs: () => null }));
vi.mock('../../../../components/StoreLink', () => ({
  default: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
}));
vi.mock('next/image', () => ({ default: () => null }));
vi.mock('../../../../components/VariantSelector', () => ({
  VariantSelector: (p: { variants: unknown[]; onVariantSelect: (v: unknown) => void }) => (
    <button type="button" onClick={() => p.onVariantSelect(p.variants[0])}>
      pick
    </button>
  ),
}));

import { LookPiecesClient } from './LookPiecesClient';

const abaya = {
  id: 'p1',
  name: 'Abaya',
  slug: 'abaya',
  price: 5000,
  inventory: 3,
  images: [],
  options: [{ name: 'Size', values: [] }],
  variants: [{ id: 'v1', name: 'Black / M', nameAr: 'أسود / M', price: 5000, inventory: 3 }],
} as unknown as Product;
const panel = { title: 'Look', titleAr: '', image: '', imageAr: '', alt: '', altAr: '' };

afterEach(cleanup);

describe('an add from the look page', () => {
  it('carries the chosen colour and size', async () => {
    render(<LookPiecesClient panel={panel as never} pieces={[abaya]} />);
    await act(async () => screen.getByText('pick').click());
    await act(async () => screen.getByText('Add to Cart').click());
    expect(addItem).toHaveBeenCalledWith(
      expect.objectContaining({
        variantId: 'v1',
        variantTitle: 'Black / M',
        variantTitleAr: 'أسود / M',
      })
    );
  });
});
