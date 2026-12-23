// @vitest-environment jsdom
/**
 * The two store-wide banners stay silent when their read fails. A read that failed for a passing reason is asked again,
 * so one bad answer does not leave a merchant without the unpaid warning or the notice to accept until the next reload.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';

const { apiGet } = vi.hoisted(() => ({ apiGet: vi.fn() }));
vi.mock('../lib/api', () => ({ apiGet, apiPost: vi.fn() }));
vi.mock('next-intl', () => ({ useLocale: () => 'en' }));
vi.mock('next/navigation', () => ({ usePathname: () => '/stores/s1/products' }));
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('../i18n/useT', () => {
  const t = (key: string) => key;
  return { useT: () => t };
});

import { BillingStatusBanner } from './billing/BillingStatusBanner';
import { billingFixture } from './billing/fixtures';
import { LegalNoticeBanner } from './legal/LegalNoticeBanner';

const failed = (status: number) => ({ data: null, error: { status, code: 'X', message: 'x' } });
const unpaid = {
  data: {
    billing: billingFixture({
      suspension: { reason: 'unpaid', at: '2026-11-01T00:00:00.000Z' },
    }),
  },
  error: null,
};
const pending = {
  data: {
    notices: [
      {
        docKey: 'terms',
        version: '1.1',
        effectiveAt: '2026-11-20',
        summary: { ar: 'أ', en: 'fees changed' },
        title: { ar: 'أ', en: 'Terms' },
        url: { ar: 'https://ebda.app/terms/', en: 'https://ebda.app/en/terms/' },
      },
    ],
  },
  error: null,
};
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  apiGet.mockReset();
});

describe.each([
  ['billing', (id: string) => <BillingStatusBanner storeId={id} />, unpaid, 'unpaidTitle'],
  ['legal notice', (id: string) => <LegalNoticeBanner storeId={id} />, pending, 'fees changed'],
])('the %s banner when its read fails', (_name, bannerOf, answer, words) => {
  const banner = () => bannerOf('s1');

  it('drops the retries of the old store after a switch', async () => {
    apiGet.mockResolvedValueOnce(failed(503)).mockResolvedValue(failed(403));
    const view = render(banner());
    await wait(0);
    view.rerender(bannerOf('s2'));
    await wait(10 * 60_000);
    // one read for each store: the wait that was running for s1 asks nothing
    expect(apiGet).toHaveBeenCalledTimes(2);
  });

  it('ignores an answer for the old store that arrives after the switch', async () => {
    let late: (value: unknown) => void = () => {};
    apiGet
      .mockReturnValueOnce(new Promise(resolve => (late = resolve)))
      .mockResolvedValue(failed(403));
    const view = render(banner());
    view.rerender(bannerOf('s2'));
    await wait(0);
    late(answer);
    await wait(0);
    expect(view.container.textContent).toBe('');
  });

  it.each([0, 429, 503])('asks again after a %s and then shows', async status => {
    apiGet.mockResolvedValueOnce(failed(status)).mockResolvedValue(answer);
    const { container } = render(banner());
    await wait(0);
    expect(container.textContent).toBe('');
    await wait(3_000);
    expect(container.textContent).toContain(words);
    expect(apiGet).toHaveBeenCalledTimes(2);
  });

  it('gives up quietly after four tries', async () => {
    apiGet.mockResolvedValue(failed(503));
    const { container } = render(banner());
    await wait(10 * 60_000);
    expect(apiGet).toHaveBeenCalledTimes(4);
    expect(container.textContent).toBe('');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([401, 403])('does not ask again after a %s', async status => {
    apiGet.mockResolvedValue(failed(status));
    render(banner());
    await wait(10 * 60_000);
    expect(apiGet).toHaveBeenCalledTimes(1);
  });

  it('stops asking once it is gone', async () => {
    apiGet.mockResolvedValue(failed(503));
    const view = render(banner());
    await wait(0);
    view.unmount();
    await wait(10 * 60_000);
    expect(apiGet).toHaveBeenCalledTimes(1);
  });
});
