// @vitest-environment jsdom
/**
 * UX:PN-1 / PN-3 / PN-2. Creating a product: one request even on a double click, no router.refresh(), lands on the
 * new product's edit page; a price under 0.01 is refused at the field; an Arabic-default store gets the Arabic name
 * first and the English one is optional.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';

const push = vi.fn();
const refresh = vi.fn();
const api = vi.hoisted(() => ({ apiGet: vi.fn(), apiPost: vi.fn() }));
const lang = vi.hoisted(() => ({ value: 'ar' }));
const photos = vi.hoisted(() => ({ failed: 0, disabled: [] as boolean[], confirm: vi.fn() }));

vi.mock('next-intl', () => {
  const t = Object.assign((key: string) => key, { has: () => true });
  return { useTranslations: () => t, useLocale: () => 'en' };
});
vi.mock('next/navigation', () => ({
  useParams: () => ({ id: 'store-1' }),
  useRouter: () => ({ push, refresh }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('../../../../../components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock('../../../../../components/ImageUpload', async () => {
  const { useEffect } = await import('react');
  return {
    MultiImageUpload: ({
      onFailedChange,
      disabled,
    }: {
      onFailedChange?: (n: number) => void;
      disabled?: boolean;
    }) => {
      photos.disabled.push(!!disabled);
      useEffect(() => {
        onFailedChange?.(photos.failed);
      }, [onFailedChange]);
      return null;
    },
  };
});
vi.mock('@/hooks/useConfirm', () => ({ useConfirm: () => photos.confirm }));
vi.mock('@/components/SearchTermsField', () => ({ SearchTermsField: () => null }));
vi.mock('@/components/AITranslateMissingButton', () => ({ AITranslateMissingButton: () => null }));
vi.mock('../../../../../lib/auth', () => ({ useAuth: () => ({ isAuthenticated: true }) }));
vi.mock('../../../../../lib/api', () => api);

import { ToastProvider } from '@ebda/ui';
import NewProductPage from './page';

const renderPage = () =>
  render(
    <ToastProvider>
      <NewProductPage />
    </ToastProvider>
  );

beforeEach(() => {
  api.apiGet.mockImplementation(async (url: string) =>
    url.includes('/admin/stores/')
      ? { data: { store: { settings: { defaultLanguage: lang.value } } } }
      : { data: { categories: [] } }
  );
  api.apiPost.mockImplementation(
    () => new Promise(resolve => setTimeout(() => resolve({ data: { product: { id: 'p1' } } }), 20))
  );
});
afterEach(() => {
  photos.failed = 0;
  photos.disabled.length = 0;
  cleanup();
  vi.clearAllMocks();
});

function fill(nameLabel: string, price: string) {
  fireEvent.change(screen.getByLabelText(nameLabel), { target: { value: 'قميص' } });
  fireEvent.change(screen.getByLabelText('fields.price'), { target: { value: price } });
}

describe('new product form', () => {
  it('double submit posts once, never refreshes, and goes to the new edit page', async () => {
    renderPage();
    await waitFor(() => expect(api.apiGet).toHaveBeenCalled());
    await screen.findByLabelText('fields.nameAr');
    fill('fields.nameAr', '120');
    const form = document.querySelector('form') as HTMLFormElement;
    fireEvent.submit(form);
    fireEvent.submit(form);
    await waitFor(() => expect(push).toHaveBeenCalled());
    expect(api.apiPost).toHaveBeenCalledTimes(1);
    expect(refresh).not.toHaveBeenCalled();
    expect(push.mock.calls[0][0]).toContain('/stores/store-1/products/p1/edit?created=1');
    // the English name is empty: only the Arabic name is sent, the API keeps the English one for the AI
    // (Ruling NAME-PAIR-1; sending the Arabic as `name` put Arabic on the English storefront)
    expect(api.apiPost.mock.calls[0][1].name).toBeUndefined();
    expect(api.apiPost.mock.calls[0][1].nameAr).toBe('قميص');
  });

  it('a duplicate-barcode refusal is said under the barcode field (row 3494), the details open, no banner', async () => {
    api.apiPost.mockResolvedValue({
      data: null,
      error: { code: 'BARCODE_IN_USE', message: 'This barcode is already used.', status: 409 },
    });
    renderPage();
    await screen.findByLabelText('fields.nameAr');
    fill('fields.nameAr', '120');
    fireEvent.submit(document.querySelector('form') as HTMLFormElement);
    const field = (await screen.findByLabelText('fields.barcode')) as HTMLInputElement;
    await waitFor(() => expect(field.getAttribute('aria-invalid')).toBe('true'));
    expect(field.getAttribute('aria-describedby')).toBeTruthy();
    expect(document.getElementById(field.getAttribute('aria-describedby')!)?.textContent).toBe(
      'This barcode is already used.'
    );
    // not in a banner at the top
    expect(document.querySelector('form > [role="alert"]')).toBeNull();
    expect(push).not.toHaveBeenCalled();
  });

  it('refuses a price under 0.01 at the field without a request', async () => {
    renderPage();
    await screen.findByLabelText('fields.nameAr');
    fill('fields.nameAr', '0');
    fireEvent.submit(document.querySelector('form') as HTMLFormElement);
    expect(await screen.findByText('errors.priceMin')).toBeTruthy();
    expect(api.apiPost).not.toHaveBeenCalled();
  });

  it('a photo that failed to upload is asked about before creating, and "no" creates nothing', async () => {
    photos.failed = 1;
    photos.confirm.mockResolvedValue(false);
    renderPage();
    await screen.findByLabelText('fields.nameAr');
    fill('fields.nameAr', '120');
    fireEvent.submit(document.querySelector('form') as HTMLFormElement);
    await waitFor(() => expect(photos.confirm).toHaveBeenCalled());
    expect(photos.confirm.mock.calls[0][0].consequence).toBe('photosFailedConsequence');
    expect(api.apiPost).not.toHaveBeenCalled();
  });

  it('the photo area is switched off while the product is being created', async () => {
    renderPage();
    await screen.findByLabelText('fields.nameAr');
    fill('fields.nameAr', '120');
    fireEvent.submit(document.querySelector('form') as HTMLFormElement);
    await waitFor(() => expect(photos.disabled).toContain(true));
    // let the submit settle: ending with it open makes the page set state after the test environment is gone
    await waitFor(() => expect(push).toHaveBeenCalled());
  });
});
