// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';

const { apiGet, pathname } = vi.hoisted(() => ({
  apiGet: vi.fn(),
  pathname: { current: '/stores/s1/products' },
}));
vi.mock('../../lib/api', () => ({ apiGet }));
vi.mock('next-intl', () => ({ useLocale: () => 'en' }));
vi.mock('next/navigation', () => ({ usePathname: () => pathname.current }));
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('../../i18n/useT', () => {
  const t = (key: string, vars?: Record<string, unknown>) =>
    vars ? `${key}:${JSON.stringify(vars)}` : key;
  return { useT: () => t };
});

import { BillingStatusBanner } from './BillingStatusBanner';
import { billingNotice, noticeText } from './notice';
import { billingFixture } from './fixtures';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  pathname.current = '/stores/s1/products';
});

const reply = (billing: unknown) => apiGet.mockResolvedValue({ data: { billing }, error: null });

describe('BillingStatusBanner', () => {
  it('fetches billing once for the store and links an unpaid suspension to the billing page', async () => {
    reply(billingFixture({ suspension: { reason: 'unpaid', at: '2026-11-01T00:00:00.000Z' } }));
    render(<BillingStatusBanner storeId="s1" />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('unpaidTitle');
    expect(screen.getByRole('link', { name: 'view' }).getAttribute('href')).toBe(
      '/stores/s1/billing'
    );
    expect(apiGet).toHaveBeenCalledTimes(1);
    expect(apiGet).toHaveBeenCalledWith('/api/v1/stores/s1/billing');
  });

  it('shows a read-only alert for a platform-suspended store (no billing reason), TEN-1', async () => {
    apiGet.mockResolvedValue({
      data: { billing: billingFixture({ suspension: null }), storeStatus: 'suspended' },
      error: null,
    });
    render(<BillingStatusBanner storeId="s1" />);
    expect((await screen.findByRole('alert')).textContent).toContain('suspendedTitle');
  });

  it('shows due-soon (<=7 days) as a calm status, and nothing for a healthy store', async () => {
    reply(billingFixture({ dueSoon: { dueAt: '2026-11-08T00:00:00.000Z', daysLeft: 4 } }));
    render(<BillingStatusBanner storeId="s1" />);
    expect((await screen.findByRole('status')).textContent).toContain('dueSoonTitle:{"n":4}');
    cleanup();

    reply(billingFixture({ dueSoon: { dueAt: '2026-11-20T00:00:00.000Z', daysLeft: 16 } }));
    const { container } = render(<BillingStatusBanner storeId="s1" />);
    await waitFor(() => expect(apiGet).toHaveBeenCalledTimes(2));
    expect(container.textContent).toBe('');
  });

  it('is hidden on the billing page itself and asks nothing there (the page asks once for itself)', async () => {
    pathname.current = '/stores/s1/billing';
    reply(billingFixture({ overdue: true }));
    const { container, rerender } = render(<BillingStatusBanner storeId="s1" />);
    await new Promise(r => setTimeout(r, 20));
    expect(apiGet).not.toHaveBeenCalled();
    expect(container.textContent).toBe('');
    // leaving the billing page for another screen of the store: now it asks, once
    pathname.current = '/stores/s1/products';
    rerender(<BillingStatusBanner storeId="s1" />);
    await waitFor(() => expect(apiGet).toHaveBeenCalledTimes(1));
  });

  it('a failed fetch shows nothing (the page itself surfaces billing errors)', async () => {
    apiGet.mockResolvedValue({ data: null, error: { code: 'X', message: 'x', status: 500 } });
    const { container } = render(<BillingStatusBanner storeId="s1" />);
    await waitFor(() => expect(apiGet).toHaveBeenCalled());
    expect(container.textContent).toBe('');
  });
});

describe('billingNotice priority', () => {
  it('unpaid beats over-limit beats overdue beats due-soon', () => {
    const all = billingFixture({
      suspension: { reason: 'unpaid', at: 'x' },
      overdue: true,
      dueSoon: { dueAt: 'x', daysLeft: 1 },
    });
    expect(billingNotice(all)).toBe('unpaid');
    expect(billingNotice({ ...all, suspension: { reason: 'over_store_limit', at: 'x' } })).toBe(
      'overStoreLimit'
    );
    expect(billingNotice({ ...all, suspension: null })).toBe('overdue');
    expect(billingNotice({ ...all, suspension: null, overdue: false })).toBe('dueSoon');
    expect(billingNotice(null)).toBeNull();
    expect(billingNotice({ ...all, suspension: null }, 'suspended')).toBe('suspended');
    expect(billingNotice({ ...all, suspension: null }, 'active')).toBe('overdue');
  });
});

describe('a waiting receipt (RECEIPT-KEEPS-SHOP-OPEN-1)', () => {
  const overdue = billingFixture({ overdue: true, suspendAt: new Date().toISOString() });
  const key = (k: string) => k;
  it('says we are checking instead of naming a pause, only while the receipt keeps the store open', () => {
    const held = { ...overdue, receiptReview: { waiting: true, keepsOpen: true } };
    expect(billingNotice(held)).toBe('receiptWaiting');
    expect(noticeText('receiptWaiting', held, key, 'en').title).toBe('receiptWaitingTitle');
    expect(billingNotice({ ...held, receiptReview: { waiting: true, keepsOpen: false } })).toBe(
      'graceEnding'
    );
  });
  it('after a rejection the banner names the date the store stays open until, also before the row is overdue', () => {
    const review = { waiting: false, keepsOpen: false, rejected: { note: 'x', last: false } };
    const no = { ...overdue, receiptReview: review };
    expect(billingNotice(no)).toBe('receiptRejected');
    expect(billingNotice({ ...no, overdue: false })).toBe('receiptRejected');
    expect(billingNotice({ ...no, suspendAt: null })).toBe('overdue');
  });
  it('a paused store with a waiting receipt reads that it opens again, not that it must pay', () => {
    const paused = { ...overdue, suspension: { reason: 'unpaid' as const, at: 'x' } };
    const waiting = { ...paused, receiptReview: { waiting: true, keepsOpen: false } };
    expect(noticeText('unpaid', waiting, key, 'en').body).toBe('unpaidReceiptBody');
    expect(noticeText('unpaid', paused, key, 'en').body).toBe('unpaidBody');
  });
  it.each([
    [{ waiting: true, keepsOpen: true, cancelAt: '2030-01-01' }, 'receiptCancelWaitingTitle'],
    [
      { waiting: true, keepsOpen: true, cancelAt: '2030-01-01', goesOn: true },
      'receiptGoesOnTitle',
    ],
    [{ waiting: true, keepsOpen: false, opensAgain: true }, 'receiptReopensTitle'],
    [
      {
        waiting: false,
        keepsOpen: false,
        cancelAt: '2030-01-01',
        rejected: { note: null, last: false },
      },
      'receiptRejectedEndingTitle',
    ],
  ])(
    'the banner on every page says the same state as the billing page (%#)',
    async (review, title) => {
      reply(billingFixture({ receiptReview: review }));
      render(<BillingStatusBanner storeId="s1" />);
      expect((await screen.findByRole('status')).textContent).toContain(title);
    }
  );
});

describe('last day of grace (BILL-NOTICE-1)', () => {
  it('shows the louder grace-ending notice within a day of suspension, the plain overdue one before', () => {
    const soon = new Date(Date.now() + 3_600_000).toISOString();
    const later = new Date(Date.now() + 2 * 86_400_000).toISOString();
    expect(billingNotice(billingFixture({ overdue: true, suspendAt: soon }))).toBe('graceEnding');
    expect(billingNotice(billingFixture({ overdue: true, suspendAt: later }))).toBe('overdue');
  });
});
