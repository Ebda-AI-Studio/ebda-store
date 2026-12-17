// @vitest-environment jsdom
/**
 * After a drag the new order is saved, and the merchant SEES it: "saving", then "saved" (kept on screen), or a failure that
 * stays until the next drag. The drag announcement ("dropped at position 1") is not a save line. Register follow-up, #1524.
 */
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { apiGet, apiPut, toast, t } = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPut: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
  t: (key: string) => key,
}));
vi.mock('../../../../lib/api', async importActual => ({
  ...(await importActual<typeof import('../../../../lib/api')>()),
  apiGet,
  apiPost: vi.fn(),
  apiPut,
  apiDelete: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useParams: () => ({ id: 'store-1' }) }));
vi.mock('next-intl', () => ({ useLocale: () => 'en' }));
vi.mock('@/i18n/useT', () => ({ useT: () => t }));
vi.mock('@ebda/ui', () => ({ useToast: () => toast }));
vi.mock('@/components/ui/Button', () => ({
  Button: (p: React.ButtonHTMLAttributes<HTMLButtonElement>) => <button {...p} />,
}));
vi.mock('../../../../components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('../../../../components/ImageUpload', () => ({ ImageUpload: () => null }));
vi.mock('../../../../components/SearchInput', () => ({ SearchInput: () => null }));
vi.mock('../../../../components/RowActions', () => ({ RowActions: () => null }));
vi.mock('./CategorySuggestionPanel', () => ({ CategorySuggestionPanel: () => null }));
vi.mock('./CategoryForm', () => ({ CategoryForm: () => null }));
vi.mock('./CategoryTable', () => ({
  CategoryTable: (p: { onDragEnd?: (e: unknown) => void }) => (
    <button
      data-testid="drag"
      onClick={() => p.onDragEnd?.({ active: { id: 'c2' }, over: { id: 'c1' } })}
    />
  ),
}));

import CategoriesPage from './page';

const cats = [
  { id: 'c1', name: 'A', slug: 'a' },
  { id: 'c2', name: 'B', slug: 'b' },
];
beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  apiGet.mockResolvedValue({ data: { categories: cats }, error: null });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('category drag: the save is visible', () => {
  it('the status and alert lines exist from the first render, empty, so a screen reader hears the later text', async () => {
    render(<CategoriesPage />);
    await screen.findByTestId('drag');
    expect(screen.getByRole('status').textContent).toBe('');
    expect(screen.getByRole('alert').textContent).toBe('');
  });

  it('shows saving while the order is written, then saved, and keeps saved on screen', async () => {
    let done!: (v: unknown) => void;
    apiPut.mockImplementation(() => new Promise(r => (done = r)));
    render(
      <StrictMode>
        <CategoriesPage />
      </StrictMode>
    );
    fireEvent.click(await screen.findByTestId('drag'));
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('reorderSaving'));
    expect(apiPut).toHaveBeenCalledTimes(1); // one write per drag, even under StrictMode
    expect(apiPut.mock.calls[0]![1]).toEqual({ orderedIds: ['c2', 'c1'] });
    done({ data: {}, error: null });
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('reorderSaved'));
    await new Promise(r => setTimeout(r, 300));
    expect(screen.getByRole('status').textContent).toContain('reorderSaved'); // not gone in a blink
  });

  it('a failed save stays on screen as an alert, and the list is read again', async () => {
    apiPut.mockResolvedValue({ data: null, error: { message: 'offline', status: 0 } });
    render(<CategoriesPage />);
    const reads = () => apiGet.mock.calls.filter(c => String(c[0]).endsWith('/categories')).length;
    fireEvent.click(await screen.findByTestId('drag'));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('reorderFailed'));
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('reorderFailed');
    const before = reads();
    await new Promise(r => setTimeout(r, 300));
    expect(screen.getByRole('alert').textContent).toContain('reorderFailed'); // still there
    expect(before).toBeGreaterThan(1); // reverted to the server's order
  });

  it('when the list cannot be read again either, the line does NOT claim the saved order is shown', async () => {
    apiPut.mockResolvedValue({ data: null, error: { message: 'offline', status: 0 } });
    render(<CategoriesPage />);
    await screen.findByTestId('drag');
    apiGet.mockResolvedValue({ data: null, error: { message: 'offline', status: 0 } }); // the re-read fails
    fireEvent.click(screen.getByTestId('drag'));
    await waitFor(() =>
      expect(
        screen.getAllByRole('alert').some(a => a.textContent?.includes('reorderFailedStale'))
      ).toBe(true)
    );
    expect(screen.queryByText('reorderFailed')).toBeNull(); // "shows the saved order again" would be untrue
  });
});
