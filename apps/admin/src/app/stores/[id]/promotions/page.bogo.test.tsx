// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import en from '@/i18n/messages/en.json';
import { apiGet, apiPost } from '../../../../lib/api';

const translations = new Map<string, (key: string) => string>();
vi.mock('@/i18n/useT', () => ({
  useT: (namespace: string) => {
    if (!translations.has(namespace))
      translations.set(
        namespace,
        key =>
          `${namespace}.${key}`
            .split('.')
            .reduce<unknown>(
              (value, part) => (value as Record<string, unknown>)?.[part],
              en
            ) as string
      );
    return translations.get(namespace)!;
  },
}));
vi.mock('next/navigation', () => ({ useParams: () => ({ id: 's1' }) }));
vi.mock('@/hooks/useInlineFormGuard', () => ({ useInlineFormGuard: () => undefined }));
vi.mock('@/hooks/useConfirm', () => ({ useConfirm: () => async () => true }));
vi.mock('../../../../components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('@/components/mobile/DataTable', () => ({ DataTable: () => null }));
vi.mock('@/components/mobile/BottomSheet', () => ({
  BottomSheet: ({ children, footer }: { children: React.ReactNode; footer: React.ReactNode }) => (
    <section>
      {children}
      {footer}
    </section>
  ),
}));
vi.mock('../_components/ScopePicker', () => ({ ScopePicker: () => null }));
vi.mock('../../../../lib/api', () => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiPut: vi.fn(),
  apiDelete: vi.fn(),
}));
import PromotionsPage from './page';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('buy-one-get-one promotion form', () => {
  it('saves the cheapest-eligible rule without asking for a percentage or amount', async () => {
    vi.mocked(apiGet).mockResolvedValue({
      data: { promotions: [], groups: [] },
      error: null,
    } as never);
    vi.mocked(apiPost).mockResolvedValue({ data: {}, error: null } as never);
    render(<PromotionsPage />);
    fireEvent.click(await screen.findByRole('button', { name: en.promotions.page.addFirst }));
    fireEvent.change(screen.getByLabelText(en.promotions.page.name), {
      target: { value: 'Mix and match' },
    });
    fireEvent.change(screen.getByLabelText(en.promotions.page.type), {
      target: { value: 'buy_one_get_one' },
    });
    expect(screen.getByText(en.promotions.page.buyOneGetOneHelp)).toBeTruthy();
    expect(screen.queryByLabelText(en.promotions.page.valueLabelFixed)).toBeNull();
    expect(screen.queryByLabelText(en.promotions.page.maxDiscount)).toBeNull();
    const save = screen.getByRole('button', { name: en.promotions.page.save });
    expect((save as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(save);
    await waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith(
        '/api/v1/stores/s1/promotions',
        expect.objectContaining({
          name: 'Mix and match',
          type: 'fixed',
          value: 0,
          maxDiscount: null,
          buyOneGetOneFree: true,
        })
      )
    );
  });

  it('warns that an unscoped buy-one-get-one applies to the whole shop', async () => {
    vi.mocked(apiGet).mockResolvedValue({
      data: { promotions: [], groups: [] },
      error: null,
    } as never);
    render(<PromotionsPage />);
    fireEvent.click(await screen.findByRole('button', { name: en.promotions.page.addFirst }));
    fireEvent.change(screen.getByLabelText(en.promotions.page.type), {
      target: { value: 'buy_one_get_one' },
    });
    expect(screen.getByText(en.promotions.page.buyOneGetOneNoScopeWarning)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(en.promotions.page.type), {
      target: { value: 'percentage' },
    });
    expect(screen.queryByText(en.promotions.page.buyOneGetOneNoScopeWarning)).toBeNull();
  });
});
