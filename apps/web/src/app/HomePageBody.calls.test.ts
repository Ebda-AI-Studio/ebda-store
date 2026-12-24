import { describe, it, expect, vi, afterEach } from 'vitest';
import type { ResolvedStore } from '../lib/store-resolver';

/**
 * Row 3661: a first visit to a shop with no featured products asks for the latest 8 instead. That second question needs
 * only the featured answer, so it must not also wait for the other rows of the page.
 */
vi.mock('./HomePageContent', () => ({ HomePageContent: () => null }));
vi.mock('../builder/preview/BuilderPreviewShell', () => ({ BuilderPreviewShell: () => null }));

const { HomePageBody } = await import('./HomePageBody');

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const store = {
  id: 'store1',
  slug: 'quiet',
  name: 'Quiet',
  settings: {},
} as unknown as ResolvedStore;
const ok = (data: unknown) => ({ ok: true, status: 200, json: async () => ({ data }) });

/** Every API path asked, in order. The newest-products row answers only when the test lets it. */
function fakeApi(featured: unknown[]) {
  const asked: string[] = [];
  let release = () => {};
  const held = new Promise<void>(resolve => {
    release = resolve;
  });
  global.fetch = vi.fn(async (input: unknown) => {
    const path = String(input).replace(/^.*\/public\//, '');
    asked.push(path);
    if (path.startsWith('products?sort=newest')) await held;
    if (path.startsWith('products?featured=true')) return ok({ products: featured });
    return ok({ products: [] });
  }) as unknown as typeof fetch;
  return { asked, release };
}

describe('home page reads', () => {
  it('asks for the latest 8 while the newest row is still loading', async () => {
    const api = fakeApi([]);
    const page = HomePageBody({ store });
    await vi.waitFor(() => expect(api.asked).toContain('products?limit=8&facets=0'), {
      timeout: 2000,
    });
    api.release();
    await page;
    expect(api.asked.filter(p => p === 'products?limit=8&facets=0')).toHaveLength(1);
    expect(api.asked.filter(p => p.startsWith('products?featured=true'))).toHaveLength(1);
  });

  it('never asks for the latest 8 when the shop has featured products', async () => {
    const api = fakeApi([{ id: 'p1', name: 'One', slug: 'one', price: 100 }]);
    api.release();
    await HomePageBody({ store });
    expect(api.asked).not.toContain('products?limit=8&facets=0');
  });
});
