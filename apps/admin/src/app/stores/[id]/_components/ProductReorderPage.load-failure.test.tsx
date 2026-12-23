// @vitest-environment jsdom
/** A failed list request is an error with "try again", never "no products". */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { apiGet } from '../../../../lib/api';

vi.mock('next-intl', () => ({ useLocale: () => 'en' }));
vi.mock('@ebda/ui', async original => ({
  ...(await original<typeof import('@ebda/ui')>()),
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));
vi.mock('@/hooks/useUnsavedChangesGuard', () => ({ useUnsavedChangesGuard: () => {} }));
vi.mock('../../../../components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('../../../../lib/api', () => ({ apiGet: vi.fn(), apiPut: vi.fn() }));

import { ProductReorderPage, type ReorderPageTranslations } from './ProductReorderPage';

const translations = {
  retry: 'retry-it',
  empty: 'nothing-here',
  productCount: () => '',
  sku: () => '',
} as unknown as ReorderPageTranslations;

afterEach(cleanup);

describe('product order page: a failed request', () => {
  it('shows the error with a retry, not the empty text', async () => {
    vi.mocked(apiGet).mockResolvedValue({ data: null, error: { message: 'boom' } } as never);
    render(
      <ProductReorderPage
        storeId="s1"
        listEndpoint="/list"
        reorderEndpoint="/reorder"
        backHref="/back"
        translations={translations}
        emptyIcon={null}
      />
    );
    expect(await screen.findByText('boom')).toBeTruthy();
    expect(screen.queryByText('nothing-here')).toBeNull();

    vi.mocked(apiGet).mockResolvedValue({ data: { products: [] }, error: null } as never);
    fireEvent.click(screen.getByText('retry-it'));
    expect(await screen.findByText('nothing-here')).toBeTruthy();
  });
});
