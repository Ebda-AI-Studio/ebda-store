// @vitest-environment jsdom
/**
 * Review of row 4282 group 2: the two chip reads drew their retry button INSIDE the card's link, so "try again" also
 * opened that page, and a button inside a link is not valid HTML.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { apiGet } = vi.hoisted(() => ({ apiGet: vi.fn() }));
vi.mock('@/lib/api', () => ({ apiGet }));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: { role: 'store_admin' } }) }));
vi.mock('next/navigation', () => ({ useParams: () => ({ id: 's1' }) }));
vi.mock('next/link', () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('@/i18n/useT', () => {
  const t = (key: string) => key;
  return { useT: () => t };
});
vi.mock('@/components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('@/hooks/useFeatures', () => {
  const features = { isEnabled: () => true };
  return { useFeatures: () => features };
});
vi.mock('@/hooks/useAttention', () => ({
  useAttention: () => ({ bySection: {}, hasInfoBySection: {} }),
}));
vi.mock('@/components/attention/AttentionBadge', () => ({ AttentionBadge: () => null }));
vi.mock('@/components/attention/NeedsAttentionList', () => ({ NeedsAttentionList: () => null }));
vi.mock('@/components/SettingsSearch', () => ({ SettingsSearch: () => null }));
vi.mock('@/components/store-status/StoreStatusControl', () => ({
  StoreStatusControl: () => null,
}));
vi.mock('@/components/billing/SubscriptionPlanRow', () => ({ SubscriptionPlanRow: () => null }));
vi.mock('./_components/OwnerStoreLifecycle', () => ({ OwnerStoreLifecycle: () => null }));
vi.mock('./ConnectChatCard', () => ({ ConnectChatCard: () => null }));

import StoreSettingsPage from './page';

afterEach(() => {
  cleanup();
  apiGet.mockReset();
});

const refused = { data: null, error: { code: 'X', message: 'refused', status: 500 } };

describe('settings hub: a chip read that fails', () => {
  it.each([
    ['branding', '/api/v1/stores/s1'],
    ['SEO', '/api/v1/stores/s1/seo'],
  ])('%s: the retry is outside the card link and reads again', async (_card, url) => {
    apiGet.mockImplementation(async (asked: string) =>
      asked === url ? refused : { data: null, error: null }
    );
    render(<StoreSettingsPage />);

    expect(await screen.findByText('refused')).toBeTruthy();
    const retry = screen.getByText('defaultRetry').closest('button') as HTMLButtonElement;
    expect(retry.closest('a')).toBeNull();

    const before = apiGet.mock.calls.filter(([u]) => u === url).length;
    fireEvent.click(retry);
    await waitFor(() =>
      expect(apiGet.mock.calls.filter(([u]) => u === url).length).toBeGreaterThan(before)
    );
  });
});
