// @vitest-environment jsdom
/**
 * The product page's add carries the chosen options, so the line shows them before the server answers. Rendered through the
 * Dahab branch with its presentation stubbed: every buy button on every skin calls the same handler.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import type { Product } from '@/lib/api';

const addItem = vi.hoisted(() => vi.fn(async () => false));
vi.mock('next/navigation', () => ({ useParams: () => ({ slug: 'abaya' }) }));
vi.mock('next/dynamic', () => ({ default: () => () => null }));
vi.mock('@/lib/api', () => ({ api: { beaconProductView: vi.fn() } }));
vi.mock('@ebda/ui', async original => ({
  ...(await original<typeof import('@ebda/ui')>()),
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));
vi.mock('../../../contexts/CartContext', () => ({
  useCart: () => ({ addItem, itemCount: 0 }),
}));
vi.mock('../../../contexts/StoreContext', () => ({
  useStore: () => ({ store: { id: 's1', theme: {}, currency: 'EGP' }, layout: undefined }),
  useStoreUrl: () => (p: string) => p,
  useStoreTemplate: () => 'dahab',
}));
vi.mock('../../../contexts/FeatureContext', () => ({
  useFeatures: () => ({ isEnabled: () => false }),
}));
vi.mock('../../../contexts/LanguageContext', async original => ({
  ...(await original<typeof import('../../../contexts/LanguageContext')>()),
  useLanguage: () => ({ language: 'en', t: (en: string) => en }),
}));
vi.mock('../../../hooks/useLocalePrice', () => ({ useLocalePrice: () => String }));
vi.mock('../../../hooks/useNumerals', () => ({
  useNumerals: () => ({ localize: String, numerals: 'latn' }),
}));
vi.mock('../../../hooks/useTemplateComponents', () => ({
  useTemplateComponents: () => ({ isLoading: false }),
}));
vi.mock('../../../components', () => ({
  ShopChrome: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SectionErrorBoundary: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock('../../../components/MarketingPixels', () => ({
  trackViewContent: vi.fn(),
  trackAddToCart: vi.fn(),
}));
vi.mock('../../../templates/shared/WaMeButtons', () => ({
  WaMeProductButton: () => null,
  useHasWaMeProductButton: () => false,
}));
vi.mock('../../../templates/dahab/ProductDetail', () => ({
  DahabProductDetail: ({ onAddToCart }: { onAddToCart: () => void }) => (
    <button type="button" onClick={onAddToCart}>
      add
    </button>
  ),
}));

import ProductDetailClient from './ProductDetailClient';

// one variant and no option groups: the page holds it without a picker
const abaya = {
  id: 'p1',
  name: 'Abaya',
  slug: 'abaya',
  price: 5000,
  inventory: 3,
  images: [],
  categories: [],
  options: [],
  variants: [{ id: 'v1', name: 'Black / M', nameAr: 'أسود / M', price: 5000, inventory: 3 }],
} as unknown as Product;

afterEach(cleanup);

describe('an add from the product page', () => {
  it('carries the chosen colour and size', async () => {
    render(<ProductDetailClient initialProduct={abaya} />);
    await act(async () => screen.getByText('add').click());
    expect(addItem).toHaveBeenCalledWith(
      expect.objectContaining({
        variantId: 'v1',
        variantTitle: 'Black / M',
        variantTitleAr: 'أسود / M',
      }),
      1
    );
  });
});
