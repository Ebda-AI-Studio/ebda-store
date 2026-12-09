// @vitest-environment jsdom
/**
 * B7 wiring of the product edit page: the store's primary language leads every bilingual group, an Arabic-only
 * update omits `name` (NAME-PAIR-1) while at least one name is required, a refused save opens + scrolls to the
 * section holding the problem without leaving the bar busy, and a re-run of the load effect never collapses what
 * the merchant opened.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { forwardRef, type ReactNode } from 'react';

const api = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiPut: vi.fn(),
  apiDelete: vi.fn(),
}));
const store = vi.hoisted(() => ({ lang: 'ar', product: {} as Record<string, unknown> }));
const tHolder = vi.hoisted(() => ({
  t: null as unknown as ((k: string) => string) & { rich: (k: string) => string },
}));

const makeT = () =>
  Object.assign((key: string) => key, { rich: (key: string) => key, has: () => true });
tHolder.t = makeT();

vi.mock('next-intl', () => ({ useTranslations: () => tHolder.t, useLocale: () => 'ar' }));
vi.mock('next/navigation', () => ({
  useParams: () => ({ id: 'store-1', productId: 'p1' }),
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next/link', () => ({
  default: ({ children }: { children: ReactNode }) => <a>{children}</a>,
}));
vi.mock('../../../../../../components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: ReactNode }) => <div>{children}</div>,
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
vi.mock('@/hooks/useConfirm', () => ({ useConfirm: () => async () => true }));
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
vi.mock('./_components/ViewInStoreLink', () => ({ ViewInStoreLink: () => null }));
vi.mock('./_components/GoldPricingCard', () => ({ GoldPricingCard: () => null }));
vi.mock('./_components/WholesalePricingCard', () => ({ WholesalePricingCard: () => null }));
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
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

const save = () => fireEvent.click(screen.getByText('actions.saveProduct'));
const loaded = () => screen.findByTestId('product-name-group');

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
});
