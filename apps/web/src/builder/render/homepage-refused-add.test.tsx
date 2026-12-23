// @vitest-environment jsdom
/** A home page product grid says "added" only when the add went into the cart. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AddToCartButton } from '@ebda/ui';
import { layoutToDefinition, resolveLayoutSettings } from '@ebda/shared';

const h = vi.hoisted(() => ({ addItem: vi.fn() }));
vi.mock('../../contexts/CartContext', () => ({ useCart: () => ({ addItem: h.addItem }) }));
vi.mock('../../contexts/StoreContext', () => ({
  useStore: () => ({ store: { id: 's1', currency: 'EGP', theme: {} } }),
  useStoreUrl: () => (p: string) => p,
}));
vi.mock('../../contexts/LanguageContext', () => ({
  useLanguage: () => ({ language: 'en', t: (en: string) => en }),
}));
vi.mock('../../components', () => ({
  SectionErrorBoundary: (p: { children: ReactNode }) => <>{p.children}</>,
}));
vi.mock('../../templates/adapters', () => ({
  toTemplateProduct: (p: unknown) => p,
  toTemplateCategory: (c: unknown) => c,
}));
vi.mock('../../lib/serverTemplate', () => ({
  getHomepageTemplate: () => ({
    ProductGrid: (p: { onAddToCart: (id: string) => Promise<void> }) => (
      <AddToCartButton productId="p1" onAddToCart={p.onAddToCart} />
    ),
  }),
}));

import { PageRenderer } from './PageRenderer';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const full = layoutToDefinition(resolveLayoutSettings({}, 'qamar'));
const definition = { ...full, sections: full.sections.filter(n => n.id === 'new-arrivals') };
const product = { id: 'p1', name: 'Ring', price: 100, slug: 'ring', images: [] } as never;

async function press() {
  render(
    <PageRenderer
      definition={definition}
      templateId="qamar"
      featuredProducts={[]}
      newArrivals={[product]}
      bestSellers={[]}
      categories={[]}
      testimonials={[]}
      extraProducts={[]}
      onSalePool={[]}
    />
  );
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /add to cart/i }));
  });
}

describe('home page add', () => {
  it('a refused add leaves the button as it was', async () => {
    h.addItem.mockResolvedValue(false);
    await press();
    expect(h.addItem).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: /added/i })).toBeNull();
  });

  it('an add that worked says added', async () => {
    h.addItem.mockResolvedValue(true);
    await press();
    expect(screen.getByRole('button', { name: /added/i })).toBeTruthy();
  });
});
