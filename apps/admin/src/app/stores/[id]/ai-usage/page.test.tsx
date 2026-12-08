// @vitest-environment jsdom
/** UX:CU-1 - a failed log fetch is an error with a retry, not an empty table. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { apiGet } = vi.hoisted(() => ({ apiGet: vi.fn() }));
vi.mock('../../../../lib/api', () => ({ apiGet }));
vi.mock('next/navigation', () => ({ useParams: () => ({ id: 'store-1' }) }));
vi.mock('../../../../lib/auth', () => ({ useAuth: () => ({ isAuthenticated: true }) }));
vi.mock('../../../../i18n/useT', () => ({
  useT: (ns?: string) =>
    Object.assign((key: string) => `${ns ? `${ns}.` : ''}${key}`, {
      has: (key: string) => key === 'featureNames.seo',
    }),
}));
vi.mock('@/i18n/useT', () => ({
  useT: (ns?: string) =>
    Object.assign((key: string) => `${ns ? `${ns}.` : ''}${key}`, {
      has: (key: string) => key === 'featureNames.seo',
    }),
}));
vi.mock('../../../../components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('../../../../components/ai/AiUsageSummaryCard', () => ({ AiUsageSummaryCard: () => null }));
vi.mock('../../../../components/ai/AiSwitchCard', () => ({ AiSwitchCard: () => null }));
vi.mock('../../../../components/AdminSkeleton', () => ({
  AdminSkeletonPage: () => <div data-testid="skeleton" />,
}));

import AiUsagePage from './page';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('store ai-usage log wording', () => {
  it('names the feature in words, and an unknown one still reads as text; no model column', async () => {
    // the wide table: the subject column is not on a phone
    vi.stubGlobal('matchMedia', () => ({
      matches: true,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    const row = {
      id: 'r1',
      feature: 'seo',
      model: 'some-model-id',
      inputTokens: 1,
      outputTokens: 1,
      createdAt: '2026-12-01T10:00:00.000Z',
    };
    apiGet.mockResolvedValueOnce({
      data: {
        rows: [
          { ...row, subjectType: 'product', subjectId: '1a2b3c4d-0000-4000-8000-000000000000' },
          { ...row, id: 'r2', feature: 'brand_new' },
        ],
        total: 2,
        page: 1,
        pageSize: 20,
        pages: 1,
      },
    });
    render(<AiUsagePage />);
    expect((await screen.findAllByText('aiUsage.featureNames.seo')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('Brand New').length).toBeGreaterThan(0);
    expect(screen.queryByText('some-model-id')).toBeNull();
    expect(screen.getAllByText('aiUsage.table.subjectProduct').length).toBeGreaterThan(0);
    expect(document.body.innerHTML).not.toContain('1a2b3c4d');
  });
});

describe('store ai-usage log states', () => {
  it('shows the localized error with a retry that refetches', async () => {
    apiGet.mockResolvedValueOnce({ error: { code: 'SERVER_ERROR', status: 500, message: 'x' } });
    render(<AiUsagePage />);
    expect(await screen.findByText('aiUsage.table.loadError')).toBeTruthy();
    apiGet.mockResolvedValueOnce({
      data: { rows: [], total: 0, page: 1, pageSize: 20, pages: 0 },
    });
    fireEvent.click(screen.getByRole('button', { name: 'components.errorState.defaultRetry' }));
    expect(await screen.findByText('aiUsage.table.empty')).toBeTruthy();
    await waitFor(() => expect(apiGet).toHaveBeenCalledTimes(2));
  });
});
