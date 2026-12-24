// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, cleanup, fireEvent } from '@testing-library/react';

const apiGet = vi.fn();
vi.mock('../../../../lib/api', () => ({ apiGet: (...a: unknown[]) => apiGet(...a) }));
vi.mock('@/i18n/useT', () => ({
  useT: () => (k: string, v?: object) => (v ? `${k}|${JSON.stringify(v)}` : k),
}));
vi.mock('@ebda/ui', () => ({
  Button: ({ children, onClick }: { children: React.ReactNode; onClick?: () => void }) => (
    <button onClick={onClick}>{children}</button>
  ),
}));
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

const feed = vi.hoisted(() => ({
  items: [] as unknown[],
  loaded: true,
  failed: false,
  refresh: vi.fn(),
}));
vi.mock('../../../../hooks/useAttention', () => ({
  useAttention: () => ({ ...feed, actionCount: feed.items.length }),
}));
vi.mock('next-intl', () => ({ useLocale: () => 'ar' }));
const plan = vi.hoisted(() => ({ seo: true, loadFailed: false }));
vi.mock('../../../../hooks/useFeatures', () => ({
  useFeatures: () => ({
    // like the real hook: with no flags it answers true for everything
    isEnabled: (k: string) => (k === 'seo' && !plan.loadFailed ? plan.seo : true),
    isLoading: false,
    loadFailed: plan.loadFailed,
  }),
}));

import { NeedsAction } from './NeedsAction';

const ok = (data: unknown) => Promise.resolve({ data, error: null });
const fail = (status = 500) =>
  Promise.resolve({ data: null, error: { message: 'x', status, code: 'SERVER_ERROR' } });

beforeEach(() => {
  feed.items = [];
  feed.loaded = true;
  feed.failed = false;
  feed.refresh.mockReset();
  plan.seo = true;
  plan.loadFailed = false;
  apiGet.mockReset();
  cleanup();
});

describe('dashboard "needs action" row', () => {
  it('shows only the tiles with something waiting, linked to the right page', async () => {
    apiGet.mockImplementation((url: string) => {
      if (url.includes('/orders?')) return ok({ meta: { total: 3 } });
      if (url.includes('low-stock')) return ok({ products: [] });
      if (url.includes('returns/admin/stats')) return ok({ stats: { pending: 2 } });
      return ok({ meta: { total: 0 } });
    });
    render(<NeedsAction storeId="s1" />);
    await waitFor(() => expect(screen.getByText('orders')).toBeTruthy());
    expect(screen.getByText('3')).toBeTruthy();
    expect(screen.getByText('returns')).toBeTruthy();
    expect(screen.queryByText(/^lowStock/)).toBeNull();
    expect(screen.queryByText('reviews')).toBeNull();
    expect(screen.getByText('orders').closest('a')?.getAttribute('href')).toBe(
      '/stores/s1/orders?status=pending'
    );
  });

  it('"running low" names its limit, and it is the limit that was asked for', async () => {
    apiGet.mockImplementation((url: string) =>
      url.includes('low-stock')
        ? ok({ products: Array(20).fill({}), total: 45 })
        : ok({ meta: { total: 0 } })
    );
    render(<NeedsAction storeId="s1" />);
    expect(await screen.findByText('lowStockUpTo|{"limit":10}')).toBeTruthy();
    expect(screen.getByText('45')).toBeTruthy(); // all of them, not the 20 in the list
    expect(apiGet).toHaveBeenCalledWith('/api/v1/stores/s1/analytics/low-stock?threshold=10');
  });

  it('STORE-QA-29: an active store with empty SEO fields gets an SEO tile linking to /seo', async () => {
    apiGet.mockImplementation((url: string) =>
      url.endsWith('/seo')
        ? ok({
            seo: { metaTitle: '', metaTitleAr: '', metaDescription: '', metaDescriptionAr: '' },
          })
        : ok({ meta: { total: 0 }, products: [], stats: { pending: 0 } })
    );
    render(<NeedsAction storeId="s1" />);
    await waitFor(() => expect(screen.getByText('seoMissing')).toBeTruthy());
    expect(screen.getByText('seoMissing').closest('a')?.getAttribute('href')).toBe(
      '/stores/s1/seo'
    );
  });

  it('no SEO tile once a title exists', async () => {
    apiGet.mockImplementation((url: string) =>
      url.endsWith('/seo')
        ? ok({ seo: { metaTitleAr: 'متجري' } })
        : ok({ meta: { total: 0 }, products: [], stats: { pending: 0 } })
    );
    render(<NeedsAction storeId="s1" />);
    await waitFor(() => expect(screen.getByText('allClear')).toBeTruthy());
    expect(screen.queryByText('seoMissing')).toBeNull();
  });

  it('says all clear when every count is zero', async () => {
    apiGet.mockImplementation(() =>
      ok({ meta: { total: 0 }, products: [], stats: { pending: 0 }, metaTitle: 'x' })
    );
    render(<NeedsAction storeId="s1" />);
    await waitFor(() => expect(screen.getByText('allClear')).toBeTruthy());
  });

  it('shows ONE error tile with a retry when every read fails, never zeros', async () => {
    apiGet.mockImplementation(() => fail());
    render(<NeedsAction storeId="s1" />);
    await waitFor(() => expect(screen.getByText('loadFailed')).toBeTruthy());
    expect(screen.getByText('retry')).toBeTruthy();
    expect(screen.queryByText('allClear')).toBeNull();
  });

  it.each([402, 403])(
    'a count refused with %i (not in the plan) hides that tile and can still be all clear',
    async status => {
      apiGet.mockImplementation((url: string) =>
        url.includes('returns/admin/stats')
          ? fail(status)
          : ok({ meta: { total: 0 }, products: [], metaTitle: 'x' })
      );
      render(<NeedsAction storeId="s1" />);
      await waitFor(() => expect(screen.getByText('allClear')).toBeTruthy());
      expect(screen.queryByText('returns')).toBeNull();
      expect(screen.queryByText('loadFailed')).toBeNull();
    }
  );

  it('two failed counts and a failed feed make ONE box, naming none of them', async () => {
    apiGet.mockImplementation((url: string) =>
      url.includes('returns/admin/stats') || url.includes('low-stock')
        ? fail()
        : ok({ meta: { total: 0 }, products: [], stats: { pending: 0 }, metaTitle: 'x' })
    );
    feed.loaded = false;
    feed.failed = true;
    render(<NeedsAction storeId="s1" />);
    await waitFor(() => expect(screen.getByText('loadFailed')).toBeTruthy());
    expect(screen.getAllByText('loadFailed')).toHaveLength(1);
    expect(screen.getAllByText('retry')).toHaveLength(1);
    expect(screen.queryByText('returns')).toBeNull();
    expect(screen.queryByText(/^lowStock/)).toBeNull();
  });

  it('a count that could not be read says so, with a retry, and is not all clear', async () => {
    let broken = true;
    apiGet.mockImplementation((url: string) =>
      url.includes('returns/admin/stats') && broken
        ? fail()
        : ok({ meta: { total: 0 }, products: [], stats: { pending: 0 }, metaTitle: 'x' })
    );
    render(<NeedsAction storeId="s1" />);
    await waitFor(() => expect(screen.getByText('loadFailed')).toBeTruthy());
    // the tile's label claims something is waiting, which nobody knows
    expect(screen.queryByText('returns')).toBeNull();
    expect(screen.queryByText('allClear')).toBeNull();
    broken = false;
    fireEvent.click(screen.getByText('retry'));
    await waitFor(() => expect(screen.getByText('allClear')).toBeTruthy());
  });

  it('STORE-QA-29: reads the flat answer GET /stores/:id/seo really sends', async () => {
    apiGet.mockImplementation((url: string) =>
      url.endsWith('/seo')
        ? ok({ metaTitle: null, metaTitleAr: null, metaDescription: null, metaDescriptionAr: null })
        : ok({ meta: { total: 0 }, products: [], stats: { pending: 0 } })
    );
    render(<NeedsAction storeId="s1" />);
    await waitFor(() => expect(screen.getByText('seoMissing')).toBeTruthy());
    expect(screen.queryByText('loadFailed')).toBeNull();
    expect(screen.queryByText('1')).toBeNull(); // yes/no job: a "1" counts nothing
  });

  const zero = () =>
    apiGet.mockImplementation(() =>
      ok({ meta: { total: 0 }, products: [], stats: { pending: 0 }, metaTitle: 'x' })
    );

  it('is not all clear while the attention feed has not arrived', async () => {
    zero();
    feed.loaded = false;
    render(<NeedsAction storeId="s1" />);
    await waitFor(() => expect(apiGet).toHaveBeenCalled());
    await new Promise(r => setTimeout(r, 0));
    expect(screen.queryByText('allClear')).toBeNull();
    expect(screen.queryByText('loadFailed')).toBeNull();
  });

  it('says it could not load when the attention feed failed, and retries it', async () => {
    zero();
    feed.loaded = false;
    feed.failed = true;
    render(<NeedsAction storeId="s1" />);
    await waitFor(() => expect(screen.getByText('loadFailed')).toBeTruthy());
    expect(screen.queryByText('allClear')).toBeNull();
    fireEvent.click(screen.getByText('retry'));
    expect(feed.refresh).toHaveBeenCalled();
  });

  it('every count refused (nothing is theirs to see): no error box, no "all clear", nothing', async () => {
    apiGet.mockImplementation(() => fail(403));
    plan.seo = false;
    const { container } = render(<NeedsAction storeId="s1" />);
    await waitFor(() => expect(container.textContent).toBe(''));
  });

  it('a plan without SEO gets no SEO job it could not save', async () => {
    zero();
    apiGet.mockImplementation((url: string) =>
      url.endsWith('/seo')
        ? ok({ metaTitle: null, metaTitleAr: null })
        : ok({ meta: { total: 0 }, products: [], stats: { pending: 0 } })
    );
    plan.seo = false;
    render(<NeedsAction storeId="s1" />);
    await waitFor(() => expect(screen.getByText('allClear')).toBeTruthy());
    expect(screen.queryByText('seoMissing')).toBeNull();
  });

  it('an unread plan offers no SEO job either: the shop may not be able to save it', async () => {
    zero();
    apiGet.mockImplementation((url: string) =>
      url.endsWith('/seo')
        ? ok({ metaTitle: null, metaTitleAr: null })
        : ok({ meta: { total: 0 }, products: [], stats: { pending: 0 } })
    );
    plan.loadFailed = true;
    render(<NeedsAction storeId="s1" />);
    await waitFor(() => expect(screen.getByText('allClear')).toBeTruthy());
    expect(screen.queryByText('seoMissing')).toBeNull();
  });

  it('money and setup blockers from the attention feed show as tiles, even with nothing else waiting', async () => {
    apiGet.mockImplementation(() =>
      ok({ meta: { total: 0 }, products: [], stats: { pending: 0 } })
    );
    feed.items = [
      {
        id: 'instapay_orders_unconfirmed',
        severity: 'action',
        section: 'orders',
        title: { en: 'InstaPay payments to confirm', ar: 'تحويلات إنستاباي محتاجة تأكيدك' },
        message: { en: '', ar: '' },
        count: 2,
      },
      {
        id: 'staff_invites_pending',
        severity: 'info',
        section: 'staff',
        title: { en: 'x', ar: 'دعوات' },
        message: { en: '', ar: '' },
      },
    ];
    render(<NeedsAction storeId="s1" />);
    await waitFor(() => expect(screen.getByText('تحويلات إنستاباي محتاجة تأكيدك')).toBeTruthy());
    expect(
      screen.getByText('تحويلات إنستاباي محتاجة تأكيدك').closest('a')?.getAttribute('href')
    ).toBe('/stores/s1/orders');
    expect(screen.queryByText('دعوات')).toBeNull(); // info items never become tiles
  });
});
