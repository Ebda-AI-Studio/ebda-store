// @vitest-environment jsdom
/**
 * B2B review I5 / Task 7: the pending-applications badge on the customers tab and the Wholesale applications tab. It shows only
 * while the count is above 0 and the store is on the plan, makes no request for a store that is not, and the new tab is NOT
 * feature-keyed (the page itself shows the upgrade prompt).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { HUBS, type HubLabels } from '../hubs';

vi.mock('next-intl', () => {
  const t = Object.assign(
    (key: string, values?: Record<string, unknown>) =>
      values ? `${key} ${JSON.stringify(values)}` : key,
    { has: () => true }
  );
  return { useTranslations: () => t, useLocale: () => 'en' };
});
// The real Link hands its ref to the anchor; under React 18 a plain function mock would drop it and the strip could never scroll.
vi.mock('next/link', async () => {
  const { forwardRef } = await import('react');
  type Props = { href: string; children: React.ReactNode };
  return {
    default: forwardRef<HTMLAnchorElement, Props>(function Link({ href, children, ...r }, ref) {
      return (
        <a ref={ref} href={href} {...r}>
          {children}
        </a>
      );
    }),
  };
});
vi.mock('next/navigation', () => ({
  useParams: () => ({ id: 'store-1' }),
  usePathname: () => '/stores/store-1/orders',
}));
const feat = vi.hoisted(() => ({ on: true }));
vi.mock('../../../hooks/useFeatures', () => ({
  useFeatures: () => ({ isEnabled: () => feat.on, isLoading: false, refresh: async () => {} }),
}));
const apiGet = vi.fn();
vi.mock('../../../lib/api', () => ({ apiGet: (...a: unknown[]) => apiGet(...a) }));
vi.mock('../../../contexts/NotificationContext', () => ({
  useNotifications: () => ({ notifications: [] }),
}));

import { HubTabs } from '../HubTabs';

const labels = new Proxy({} as HubLabels, { get: (_t, key) => String(key) });
const sales = HUBS.find(h => h.key === 'sales')!;
const tabs = () => sales.buildTabs('store-1', labels);

beforeEach(() => {
  apiGet.mockReset();
  feat.on = true;
});
afterEach(cleanup);

describe('the current tab stays in view', () => {
  it('asks again when a tab is added after the first paint', () => {
    const original = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    feat.on = false;
    try {
      const view = render(<HubTabs items={tabs()} />);
      const before = scroll.mock.calls.length;
      expect(before).toBeGreaterThan(0);
      view.rerender(<HubTabs items={[{ href: '/late', label: 'late' }, ...tabs()]} />);
      expect(scroll.mock.calls.length).toBe(before + 1);
    } finally {
      if (original) Object.defineProperty(Element.prototype, 'scrollIntoView', original);
      else Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    }
  });
});

describe('wholesale pending badge', () => {
  it('both the customers tab and the Wholesale applications tab carry it; the new tab is routed to the Sales hub and not feature-keyed', () => {
    const t = tabs();
    expect(t.filter(x => x.badgeKey === 'wholesalePending').map(x => x.href)).toEqual([
      '/stores/store-1/customers',
      '/stores/store-1/wholesale-applications',
    ]);
    expect(t.find(x => x.href.endsWith('/wholesale-applications'))?.featureKey).toBeUndefined();
    expect(sales.urlPrefixes).toContain('/wholesale-applications');
  });

  it('shows the pending count on both tabs when the store is on the plan', async () => {
    apiGet.mockResolvedValue({
      data: { pendingCount: 3, oldestPendingHours: 5, overdue: false },
      error: null,
    });
    render(<HubTabs items={tabs()} />);
    await waitFor(() => expect(screen.getAllByTestId('wholesale-pending-badge')).toHaveLength(2));
    expect(screen.getAllByTestId('wholesale-pending-badge')[0]!.textContent).toBe('3');
    expect(apiGet).toHaveBeenCalledWith('/api/v1/stores/store-1/wholesale-applications/summary');
  });

  it('no badge for zero pending', async () => {
    apiGet.mockResolvedValue({
      data: { pendingCount: 0, oldestPendingHours: null, overdue: false },
      error: null,
    });
    render(<HubTabs items={tabs()} />);
    await waitFor(() => expect(apiGet).toHaveBeenCalled());
    expect(screen.queryAllByTestId('wholesale-pending-badge')).toHaveLength(0);
  });

  it('a store without the plan makes no request and shows no badge', () => {
    feat.on = false;
    render(<HubTabs items={tabs()} />);
    expect(apiGet).not.toHaveBeenCalled();
    expect(screen.queryAllByTestId('wholesale-pending-badge')).toHaveLength(0);
  });
});
