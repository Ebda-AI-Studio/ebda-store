// @vitest-environment jsdom
/** Supplier edit whose load failed: no blank form to save over the stored details, and a way to try again. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const { apiGet } = vi.hoisted(() => ({ apiGet: vi.fn() }));

vi.mock('next/navigation', () => ({
  useParams: () => ({ id: 's1' }),
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams('supplierId=sup1'),
}));
vi.mock('../../apps/admin/src/i18n/useT', () => ({ useT: () => (k: string) => k }));
vi.mock('../../apps/admin/src/components/AdminLayout', () => ({
  AdminLayout: ({ title, children }: { title: string; children: React.ReactNode }) => (
    <div>
      <h1>{title}</h1>
      {children}
    </div>
  ),
}));
vi.mock('../../apps/admin/src/components/HelpTip', () => ({ HelpTip: () => null }));
vi.mock('../../apps/admin/src/lib/api', () => ({ apiGet, apiPost: vi.fn(), apiPatch: vi.fn() }));

import Page from '../../apps/admin/src/app/stores/[id]/stock/suppliers/new/page';

afterEach(() => cleanup());

describe('supplier edit after a failed load', () => {
  it('shows the error and Retry, never the empty form, then fills the form', async () => {
    apiGet.mockResolvedValueOnce({ data: null, error: { message: 'boom' } }).mockResolvedValue({
      data: { id: 'sup1', name: 'Nile', phone: '0100', paymentTerms: 'net30', leadTimeDays: 7 },
      error: null,
    });
    render(<Page />);
    expect(await screen.findByText('boom')).toBeTruthy();
    expect(screen.queryByText('save')).toBeNull();
    expect(screen.getByRole('heading').textContent).toBe('editTitle');

    fireEvent.click(screen.getByText('retry'));
    expect(await screen.findByDisplayValue('Nile')).toBeTruthy();
    expect(screen.getByDisplayValue('0100')).toBeTruthy();
    // an edit says edit and saves; the create wording is for a new supplier only
    expect(screen.getByRole('heading').textContent).toBe('editTitle');
    expect(screen.getByText('save')).toBeTruthy();
    expect(screen.queryByText('submit')).toBeNull();
  });
});
