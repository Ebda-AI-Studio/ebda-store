// @vitest-environment jsdom
/** A failed load is not an empty list: the list pages show an error with a retry instead of "nothing here". */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const h = vi.hoisted(() => ({ apiGet: vi.fn() }));

vi.mock('../../../lib/api', () => ({ apiGet: h.apiGet, apiDelete: vi.fn() }));
vi.mock('@ebda/ui', () => ({ useToast: () => ({ error: vi.fn() }) }));
vi.mock('@/i18n/useT', () => ({ useT: () => (key: string) => key }));
vi.mock('next-intl', () => ({ useLocale: () => 'en' }));
vi.mock('../../../components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('../../../components/ConfirmActionModal', () => ({ ConfirmActionModal: () => null }));
vi.mock('../../../components/EnableOrderAlertsButton', () => ({
  EnableOrderAlertsButton: () => null,
}));
vi.mock('../../../components/ErrorState', () => ({
  ErrorState: ({ message, onRetry }: { message: string; onRetry: () => void }) => (
    <button type="button" onClick={onRetry}>
      {message}
    </button>
  ),
}));

import DevicesPage from './page';

afterEach(cleanup);

describe('a failed load', () => {
  it('shows the error with a retry, not the empty list, and the retry loads again', async () => {
    h.apiGet.mockResolvedValueOnce({ data: null, error: { message: 'server is down' } });
    h.apiGet.mockResolvedValueOnce({ data: { devices: [] }, error: null });
    render(<DevicesPage />);
    const retry = await screen.findByRole('button', { name: 'server is down' });
    expect(screen.queryByText('empty')).toBeNull();
    fireEvent.click(retry);
    await waitFor(() => expect(screen.getByText('empty')).toBeTruthy());
  });

  it.each([
    'products',
    'blog',
    'content/faqs',
    'reviews',
    'affiliates',
    'finance/fx-rates',
    'delivery',
  ])('%s draws the error state', page => {
    const src = readFileSync(join(__dirname, '../../stores/[id]', page, 'page.tsx'), 'utf8');
    // the affiliates page shows either of its two reads in the one block, so the expression may go on
    expect(src).toMatch(/<ErrorState message=\{loadError\b/);
  });
});
