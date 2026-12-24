// @vitest-environment jsdom
/**
 * B7 wiring of the product edit page: the store's primary language leads every bilingual group, an Arabic-only
 * update omits `name` (NAME-PAIR-1) while at least one name is required, a refused save opens + scrolls to the
 * section holding the problem without leaving the bar busy, and a re-run of the load effect never collapses what
 * the merchant opened.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { forwardRef, useEffect, useImperativeHandle, type ReactNode } from 'react';

const api = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiPut: vi.fn(),
  apiDelete: vi.fn(),
}));
const nav = vi.hoisted(() => ({ push: vi.fn(), created: false }));
const sizes = vi.hoisted(() => ({
  status: 'ready' as 'loading' | 'failed' | 'ready',
  validate: null as string | null,
  result: { ok: true } as { ok: boolean; message?: string },
  order: [] as string[],
  saveArgs: [] as unknown[],
  summary: null as { count: number; stock: number } | null,
}));
const store = vi.hoisted(() => ({ lang: 'ar', product: {} as Record<string, unknown> }));
const tHolder = vi.hoisted(() => ({
  t: null as unknown as ((k: string) => string) & { rich: (k: string) => string },
}));

const makeT = () =>
  Object.assign((key: string) => key, { rich: (key: string) => key, has: () => true });
// A translator that also shows the values it was given, for the tests that check what a message says.
const makeValueT = () =>
  Object.assign(
    (key: string, values?: Record<string, unknown>) =>
      values ? `${key} ${JSON.stringify(values)}` : key,
    { rich: (key: string) => key, has: () => true }
  ) as unknown as ReturnType<typeof makeT>;
tHolder.t = makeT();

vi.mock('next-intl', () => ({ useTranslations: () => tHolder.t, useLocale: () => 'ar' }));
vi.mock('next/navigation', () => ({
  useParams: () => ({ id: 'store-1', productId: 'p1' }),
  useRouter: () => ({ push: nav.push, refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(nav.created ? 'created=1' : ''),
}));
vi.mock('next/link', () => ({
  default: ({
    children,
    href,
    className,
    ...rest
  }: {
    children: ReactNode;
    href: string;
    className?: string;
    'data-testid'?: string;
  }) => (
    <a href={href} className={className} data-testid={rest['data-testid']}>
      {children}
    </a>
  ),
}));
vi.mock('../../../../../../components/AdminLayout', () => ({
  AdminLayout: ({ children, title }: { children: ReactNode; title?: string }) => (
    <div>
      <h1>{title}</h1>
      {children}
    </div>
  ),
}));
const photos = vi.hoisted(() => ({ busy: false }));
vi.mock('../../../../../../components/ImageUpload', async () => {
  const { useEffect } = await import('react');
  return {
    MultiImageUpload: ({ onBusyChange }: { onBusyChange?: (b: boolean) => void }) => {
      useEffect(() => {
        onBusyChange?.(photos.busy);
      }, [onBusyChange]);
      return null;
    },
  };
});
vi.mock('../../../../../../lib/auth', () => ({ useAuth: () => ({ isAuthenticated: true }) }));
vi.mock('../../../../../../lib/api', () => api);
vi.mock('@/lib/api', () => api);
vi.mock('@/hooks/useConfirm', () => ({
  useConfirm: () => async () => true,
  requestConfirm: vi.fn(async () => true),
}));
vi.mock('@/lib/flash-toast', () => ({ queueFlashToast: vi.fn() }));
vi.mock('@/components/SearchTermsField', () => ({ SearchTermsField: () => null }));
vi.mock('@/components/RowActions', () => ({ RowActions: () => null }));
vi.mock('@/components/SizeChartSelect', () => ({ SizeChartSelect: () => null }));
vi.mock('@/components/AICategorySuggestions', () => ({ AICategorySuggestions: () => null }));
vi.mock('../../../../../../components/AICategorySuggestions', () => ({
  AICategorySuggestions: () => null,
}));
vi.mock('../_components/Product3dModelCard', () => ({ Product3dModelCard: () => null }));
vi.mock('../_components/ProductInfoSections', () => ({
  ProductInfoSections: () => null,
  ProductSidebar: () => null,
}));
vi.mock('./_components/SizesAndOptionsCard', () => ({
  SizesAndOptionsCard: forwardRef(function SizesStub(
    { onSummary }: { onSummary?: (s: { count: number; stock: number } | null) => void },
    ref
  ) {
    useImperativeHandle(ref, () => ({
      status: () => sizes.status,
      validate: () => sizes.validate,
      save: async (o: unknown) => {
        sizes.order.push('sizes');
        sizes.saveArgs.push(o);
        return sizes.result;
      },
    }));
    useEffect(() => {
      onSummary?.(sizes.summary);
    }, [onSummary]);
    return null;
  }),
}));
vi.mock('./_components/ViewInStoreLink', () => ({ ViewInStoreLink: () => null }));
vi.mock('./_components/GoldPricingCard', () => ({ GoldPricingCard: () => null }));
vi.mock('./_components/WholesalePricingCard', () => ({
  WholesalePricingCard: ({ vatBasis }: { vatBasis: string | null }) => (
    <span data-testid="vat-basis">{vatBasis}</span>
  ),
}));
vi.mock('./_components/ProductFaqSection', () => ({
  ProductFaqSection: forwardRef(function ProductFaqSectionStub() {
    return null;
  }),
}));
vi.mock('../../../../../../components/ai/ReplaceHistory', () => ({ ReplaceHistory: () => null }));
vi.mock('./_components/AiFieldBadge', () => ({ AiFieldBadge: () => null }));
vi.mock('./_components/BalanceDescriptionButton', () => ({ BalanceDescriptionButton: () => null }));
vi.mock('@/components/AITranslateMissingButton', () => ({ AITranslateMissingButton: () => null }));

import { ToastProvider } from '@ebda/ui';
import EditProductPage from './page';

const baseProduct = () => ({
  id: 'p1',
  storeId: 'store-1',
  name: 'Gold ring',
  nameAr: 'خاتم ذهب',
  slug: 'gold-ring',
  price: 145000,
  inventory: 8,
  status: 'draft',
  isFeatured: false,
  isNew: false,
  isBestSeller: false,
  categories: [],
  images: [],
  facts: [],
  store: { id: 'store-1', name: 'Amelia', slug: 'amelia' },
});

const renderPage = () =>
  render(
    <ToastProvider>
      <EditProductPage />
    </ToastProvider>
  );

const sectionButton = (id: string) =>
  screen.getByTestId(`product-section-${id}`).querySelector('button[aria-expanded]')!;

beforeEach(() => {
  store.lang = 'ar';
  photos.busy = false;
  store.product = baseProduct();
  tHolder.t = makeT();
  Element.prototype.scrollIntoView = vi.fn();
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => {
    cb(0);
    return 0;
  });
  api.apiGet.mockImplementation(async (url: string) => {
    if (url.includes('/admin/stores/'))
      return { data: { store: { template: 'dahab', settings: { defaultLanguage: store.lang } } } };
    if (url.includes('/products/p1')) return { data: { product: store.product } };
    if (url.includes('/categories')) return { data: { categories: [] } };
    if (url.includes('/size-charts')) return { data: { sizeCharts: [] } };
    return { data: {} };
  });
  api.apiPut.mockResolvedValue({ data: { product: { slug: 'gold-ring' } } });
  sizes.status = 'ready';
  sizes.validate = null;
  sizes.result = { ok: true };
  sizes.order = [];
  sizes.saveArgs = [];
  sizes.summary = null;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

const save = () => fireEvent.click(screen.getByText('actions.saveProduct'));
const loaded = () => screen.findByTestId('product-name-group');

describe('after the first product is created (register 3318)', () => {
  it('the banner names the next step: add another product (a real link, 44 px) or add variants', async () => {
    nav.created = true;
    try {
      renderPage();
      await loaded();
      const another = screen.getByTestId('created-add-another');
      expect(another.getAttribute('href')).toBe('/stores/store-1/products/new');
      expect(another.textContent).toBe('addAnother');
      expect(another.className).toContain('h-11');
      expect(screen.getByText('createdBanner')).toBeTruthy();
      expect(screen.getByText('addVariants').getAttribute('href')).toBe(
        '/stores/store-1/products/p1/variants'
      );
    } finally {
      nav.created = false;
    }
  });

  it('an ordinary edit shows no created banner', async () => {
    renderPage();
    await loaded();
    expect(screen.queryByTestId('created-add-another')).toBeNull();
  });
});

describe('edit product page wiring (B7)', () => {
  it('an Arabic store meets the Arabic name first, an English store the English one', async () => {
    renderPage();
    const group = await loaded();
    expect(group.querySelector('input')!.getAttribute('lang')).toBe('ar');
    cleanup();
    store.lang = 'en';
    renderPage();
    const en = await loaded();
    expect(en.querySelector('input')!.getAttribute('lang')).toBe('en');
  });

  it('an emptied English name is omitted from the update, not sent empty', async () => {
    renderPage();
    const group = await loaded();
    fireEvent.change(group.querySelector('input[lang="en"]')!, { target: { value: '' } });
    save();
    await waitFor(() => expect(api.apiPut).toHaveBeenCalledTimes(1));
    const body = api.apiPut.mock.calls[0][1] as Record<string, unknown>;
    expect(body).not.toHaveProperty('name');
    expect(body).toHaveProperty('nameAr', 'خاتم ذهب');
  });

  it('refuses a save with no name in either language and shows why', async () => {
    renderPage();
    const group = await loaded();
    fireEvent.change(group.querySelector('input[lang="en"]')!, { target: { value: '' } });
    fireEvent.change(group.querySelector('input[lang="ar"]')!, { target: { value: '' } });
    save();
    expect((await screen.findAllByText('nameRequired')).length).toBeGreaterThan(0);
    expect(api.apiPut).not.toHaveBeenCalled();
  });

  it('a refused save opens its closed section, scrolls to it and leaves the bar free', async () => {
    store.product = { ...baseProduct(), leadTimeDays: 99 };
    renderPage();
    await loaded();
    expect(sectionButton('fulfilment').getAttribute('aria-expanded')).toBe('false');
    save();
    await waitFor(() =>
      expect(sectionButton('fulfilment').getAttribute('aria-expanded')).toBe('true')
    );
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
    expect(api.apiPut).not.toHaveBeenCalled();
    const saveBtn = screen.getByText('actions.saveProduct').closest('button')!;
    expect(saveBtn.disabled).toBe(false);
    expect(saveBtn.getAttribute('aria-busy')).toBeNull();
  });

  it('a re-run of the load effect does not reset which sections are open', async () => {
    const { rerender } = renderPage();
    await loaded();
    expect(sectionButton('seo').getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(sectionButton('seo'));
    expect(sectionButton('seo').getAttribute('aria-expanded')).toBe('true');
    // `t` changing identity re-runs the loading effect (it is in its deps).
    tHolder.t = makeT();
    rerender(
      <ToastProvider>
        <EditProductPage />
      </ToastProvider>
    );
    await waitFor(() => expect(api.apiGet.mock.calls.length).toBeGreaterThan(4));
    await loaded();
    expect(sectionButton('seo').getAttribute('aria-expanded')).toBe('true');
  });

  it('Save with a photo still uploading says so and sends nothing (the photo would be left out)', async () => {
    photos.busy = true;
    renderPage();
    await loaded();
    save();
    expect((await screen.findAllByText('photosUploading')).length).toBeGreaterThan(0);
    expect(api.apiPut).not.toHaveBeenCalled();
  });

  it('a re-run of the load effect does not put the older server copy over what was typed', async () => {
    const { rerender } = renderPage();
    const group = await loaded();
    const en = () => group.querySelector('input[lang="en"]') as HTMLInputElement;
    fireEvent.change(en(), { target: { value: 'Typed since load' } });
    tHolder.t = makeT();
    rerender(
      <ToastProvider>
        <EditProductPage />
      </ToastProvider>
    );
    await waitFor(() => expect(api.apiGet.mock.calls.length).toBeGreaterThan(5));
    await loaded();
    expect(
      (
        screen
          .getByTestId('product-name-group')
          .querySelector('input[lang="en"]') as HTMLInputElement
      ).value
    ).toBe('Typed since load');
  });

  describe('product with sizes: the product first, the sizes after', () => {
    beforeEach(() => {
      store.product = { ...baseProduct(), hasVariants: true, inventory: 0, price: 10000 };
      sizes.summary = { count: 3, stock: 80 };
      api.apiPut.mockImplementation(async () => {
        sizes.order.push('product');
        return { data: { product: { slug: 'gold-ring' } } };
      });
    });

    it('saves the product, then the sizes, with the price the shop charges', async () => {
      renderPage();
      await loaded();
      save();
      await waitFor(() => expect(nav.push).toHaveBeenCalled());
      expect(sizes.order).toEqual(['product', 'sizes']);
      expect(sizes.saveArgs).toEqual([{ priceMinor: 10000 }]);
    });

    it('a refused product touches no size', async () => {
      api.apiPut.mockImplementation(async () => {
        sizes.order.push('product');
        return { data: null, error: { code: 'NOT_FOUND', message: 'category gone' } };
      });
      renderPage();
      await loaded();
      save();
      expect((await screen.findAllByText('category gone')).length).toBeGreaterThan(0);
      expect(sizes.order).toEqual(['product']);
      expect(nav.push).not.toHaveBeenCalled();
    });

    it('sizes refused after the product was saved: says exactly that and stays on the page', async () => {
      sizes.result = { ok: false, message: 'M did not save' };
      tHolder.t = makeValueT();
      renderPage();
      await loaded();
      save();
      const msg = await screen.findAllByText(/productSavedSizesNot/);
      expect(msg.length).toBeGreaterThan(0);
      expect(msg[0].textContent).toContain('M did not save');
      expect(sizes.order).toEqual(['product', 'sizes']);
      expect(nav.push).not.toHaveBeenCalled();
    });

    it('a size with a missing price is refused before the product is written', async () => {
      sizes.validate = 'enter the price of M';
      renderPage();
      await loaded();
      save();
      expect((await screen.findAllByText('enter the price of M')).length).toBeGreaterThan(0);
      expect(api.apiPut).not.toHaveBeenCalled();
    });

    it('does not save while the sizes are not loaded (the parent stock must not stand in for them)', async () => {
      sizes.status = 'loading';
      renderPage();
      await loaded();
      save();
      expect((await screen.findAllByText('notReady')).length).toBeGreaterThan(0);
      expect(api.apiPut).not.toHaveBeenCalled();
    });

    it('N2: the last size was deleted (the flag is still on, the card has no sizes): the typed stock is sent and the page does not say saved without it', async () => {
      sizes.summary = null;
      store.product = { ...baseProduct(), hasVariants: true, inventory: 0 };
      renderPage();
      await loaded();
      const field = screen
        .getAllByRole('textbox')
        .find(el => (el as HTMLInputElement).value === '0')!;
      fireEvent.change(field, { target: { value: '20' } });
      save();
      await waitFor(() => expect(api.apiPut).toHaveBeenCalledTimes(1));
      expect(api.apiPut.mock.calls[0][1]).toMatchObject({ inventory: 20, expectedInventory: 0 });
    });
  });

  describe('product without sizes: stock is a checked change, sent only when changed', () => {
    it('an untouched stock is not sent at all (a sale since the page opened is not undone)', async () => {
      renderPage();
      await loaded();
      save();
      await waitFor(() => expect(api.apiPut).toHaveBeenCalledTimes(1));
      const body = api.apiPut.mock.calls[0][1] as Record<string, unknown>;
      expect(body).not.toHaveProperty('inventory');
      expect(body).not.toHaveProperty('expectedInventory');
    });

    it('a changed stock goes with the number the merchant saw', async () => {
      renderPage();
      await loaded();
      const field = screen
        .getAllByRole('textbox')
        .find(el => (el as HTMLInputElement).value === '8')!;
      fireEvent.change(field, { target: { value: '5' } });
      save();
      await waitFor(() => expect(api.apiPut).toHaveBeenCalledTimes(1));
      const body = api.apiPut.mock.calls[0][1] as Record<string, unknown>;
      expect(body).toMatchObject({ inventory: 5, expectedInventory: 8 });
    });

    it('B4: "1,500" is a stock of 1500; text that is not a number is refused and nothing is sent', async () => {
      renderPage();
      await loaded();
      const field = () =>
        screen.getAllByRole('textbox').find(el => (el as HTMLInputElement).value === '8')!;
      fireEvent.change(field(), { target: { value: 'abc' } });
      save();
      await waitFor(() => expect(screen.getAllByText(/quantityInvalid/).length).toBeGreaterThan(0));
      expect(api.apiPut).not.toHaveBeenCalled();
      fireEvent.change(
        screen.getAllByRole('textbox').find(el => (el as HTMLInputElement).value === 'abc')!,
        {
          target: { value: '1,500' },
        }
      );
      save();
      await waitFor(() => expect(api.apiPut).toHaveBeenCalledTimes(1));
      expect(api.apiPut.mock.calls[0][1]).toMatchObject({ inventory: 1500, expectedInventory: 8 });
    });

    it('a stock that moved meanwhile (409): nothing saved, the live number is named, the next save compares against it', async () => {
      api.apiPut.mockResolvedValueOnce({
        data: null,
        error: { code: 'STOCK_CHANGED', message: 'x', status: 409, details: { current: 6 } },
      });
      tHolder.t = makeValueT();
      renderPage();
      await loaded();
      const field = screen
        .getAllByRole('textbox')
        .find(el => (el as HTMLInputElement).value === '8')!;
      fireEvent.change(field, { target: { value: '5' } });
      save();
      const msg = await screen.findAllByText(/productStockChanged/);
      expect(msg[0].textContent).toContain('"current":6');
      expect(msg[0].textContent).toContain('"typed":5');
      expect(nav.push).not.toHaveBeenCalled();
      save();
      await waitFor(() => expect(api.apiPut).toHaveBeenCalledTimes(2));
      expect(api.apiPut.mock.calls[1][1]).toMatchObject({ inventory: 5, expectedInventory: 6 });
    });
  });
});

describe('a product that does not open', () => {
  const failProduct = (error: Record<string, unknown>) =>
    api.apiGet.mockImplementation(async (url: string) => {
      if (url.includes('/products/p1')) return { data: null, error };
      if (url.includes('/categories')) return { data: { categories: [] } };
      return { data: {} };
    });

  it('a lost connection says it could not load and offers another try, never "not found"', async () => {
    failProduct({ code: 'NETWORK_ERROR', status: 0, message: 'offline' });
    renderPage();
    expect(await screen.findByText('loadFailed')).toBeTruthy();
    expect(screen.queryByText('notFoundTitle')).toBeNull();
    expect(screen.queryByText('notFound')).toBeNull();
    expect(screen.queryByText('notFoundBody')).toBeNull();
    // another try loads the product
    api.apiGet.mockImplementation(async (url: string) => {
      if (url.includes('/products/p1')) return { data: { product: store.product } };
      if (url.includes('/categories')) return { data: { categories: [] } };
      return { data: {} };
    });
    fireEvent.click(screen.getByText('retry'));
    expect(await loaded()).toBeTruthy();
  });

  it('a thrown request is the same: could not load', async () => {
    api.apiGet.mockImplementation(async (url: string) => {
      if (url.includes('/products/p1')) throw new Error('aborted');
      if (url.includes('/categories')) return { data: { categories: [] } };
      return { data: {} };
    });
    renderPage();
    expect(await screen.findByText('loadFailed')).toBeTruthy();
    expect(screen.queryByText('notFoundTitle')).toBeNull();
  });

  it('only a real 404 from our API says the product is not found', async () => {
    failProduct({ code: 'NOT_FOUND', status: 404, message: 'no' });
    renderPage();
    expect(await screen.findByText('notFoundTitle')).toBeTruthy();
    expect(screen.getByText('notFoundBody')).toBeTruthy();
    expect(screen.queryByText('retry')).toBeNull();
  });
});

describe('the wholesale VAT note', () => {
  it('reads the tax settings in the shape the API sends', async () => {
    const usual = api.apiGet.getMockImplementation()!;
    api.apiGet.mockImplementation(async (url: string) =>
      url.endsWith('/tax/settings')
        ? { data: { settings: { taxEnabled: true, taxIncludedInPrice: true } } }
        : usual(url)
    );
    renderPage();
    await screen.findByTestId('product-section-wholesale');
    fireEvent.click(sectionButton('wholesale'));
    await waitFor(() => expect(screen.getByTestId('vat-basis').textContent).toBe('inclusive'));
  });
});
