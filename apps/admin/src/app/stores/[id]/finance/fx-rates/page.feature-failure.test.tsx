// @vitest-environment jsdom
/** The feature check of the exchange rates screen fails: the error with its retry, not a form over a load that never ends. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';

const { apiGet } = vi.hoisted(() => ({ apiGet: vi.fn() }));
vi.mock('@/lib/api', () => ({ apiGet, apiPost: vi.fn(), getApiUrl: () => '' }));
vi.mock('next/navigation', () => ({ useParams: () => ({ id: 's1' }) }));
vi.mock('@/i18n/useT', () => {
  const t = (key: string) => key;
  return { useT: () => t };
});
vi.mock('next-intl', () => ({ useLocale: () => 'en' }));
vi.mock('@/components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

import FxRatesPage from './page';

afterEach(cleanup);

describe('exchange rates: the feature check fails', () => {
  it('shows only the error with its retry', async () => {
    apiGet.mockResolvedValue({ data: null, error: { code: 'X', message: 'boom', status: 500 } });
    render(<FxRatesPage />);
    expect(await screen.findByText('boom')).toBeTruthy();
    expect(screen.queryByText('recordNewRate')).toBeNull();
    expect(screen.queryByText('loading')).toBeNull();
  });
});
