// @vitest-environment jsdom
/**
 * Register 11-24 QA: /stores/<id>/orders?search=EB-1234 ignored the query and listed everything. The list seeds its
 * search box from `?search=`, so the FIRST list request already carries the term (server-side filter, header).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { storeStartOfDay, storeWallDate } from '../../../../lib/store-time';

const location = vi.hoisted(() => ({ search: '' }));
const api = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPut: vi.fn(),
  apiPost: vi.fn(),
  apiFetch: vi.fn(),
}));

vi.mock('next-intl', () => {
  const t = Object.assign((key: string) => key, { has: () => true });
  return { useTranslations: () => t, useLocale: () => 'en' };
});
vi.mock('next/navigation', () => ({
  useParams: () => ({ id: 'store-1' }),
  useRouter: () => ({ push: () => {} }),
  useSearchParams: () => new URLSearchParams(location.search),
  usePathname: () => '/stores/store-1/orders',
}));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock('../../../../components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock('../../../../components/DateRangePicker', () => ({ DateRangePicker: () => null }));
vi.mock('../../../../lib/api', () => api);
vi.mock('../../../../lib/auth', () => ({ useAuth: () => ({ user: { role: 'store_admin' } }) }));

import { ToastProvider } from '@ebda/ui';
import OrdersPage from './page';

beforeEach(() => {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
  });
  api.apiGet.mockResolvedValue({ data: { orders: [], meta: { total: 0, totalPages: 1 } } });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** The first request of the order LIST itself (the page also reads .../orders/receipts/pending). */
const listCall = () => {
  const call = api.apiGet.mock.calls.find(c =>
    String(c[0]).startsWith('/api/v1/stores/store-1/orders?')
  );
  expect(call, 'the order list was requested').toBeTruthy();
  return call;
};

describe('orders list deep link', () => {
  it('a failed load shows the error alone, with no "0 of 0 orders" line under it', async () => {
    location.search = '';
    api.apiGet.mockResolvedValue({ data: null, error: { message: 'server is down' } });
    render(
      <ToastProvider>
        <OrdersPage />
      </ToastProvider>
    );
    await screen.findByText('errors.retry');
    await waitFor(() => expect(screen.queryByText('showing')).toBeNull());
  });

  it('the paid orders without a receipt are asked for only after the order list has answered', async () => {
    location.search = '';
    let answer: (v: unknown) => void = () => undefined;
    const held = new Promise(r => (answer = r));
    api.apiGet.mockImplementation(async (url: string) =>
      url.startsWith('/api/v1/stores/store-1/orders?') ? held : { data: null }
    );
    render(
      <ToastProvider>
        <OrdersPage />
      </ToastProvider>
    );
    await waitFor(() => expect(api.apiGet).toHaveBeenCalled());
    const receipts = () =>
      api.apiGet.mock.calls.filter(c => String(c[0]).endsWith('/orders/receipts/pending'));
    await new Promise(r => setTimeout(r, 50));
    expect(receipts()).toHaveLength(0);
    answer({ data: { orders: [], meta: { total: 0, totalPages: 1 } } });
    await waitFor(() => expect(receipts()).toHaveLength(1));
  });
  it('?search= seeds the box and the first list request carries the term', async () => {
    location.search = '?search=EB-1234';
    render(
      <ToastProvider>
        <OrdersPage />
      </ToastProvider>
    );
    await waitFor(() => expect(api.apiGet).toHaveBeenCalled());
    const box = (await screen
      .findByRole('searchbox')
      .catch(() => screen.getByRole('textbox'))) as HTMLInputElement;
    expect(box.value).toBe('EB-1234');
    const call = listCall();
    const headers = call?.[1];
    expect(JSON.stringify(headers ?? '')).toContain('EB-1234');
  });
  it('?status=pending (the dashboard "New orders" tile) opens on that tab and the first request filters', async () => {
    location.search = '?status=pending';
    render(
      <ToastProvider>
        <OrdersPage />
      </ToastProvider>
    );
    await waitFor(() => expect(api.apiGet).toHaveBeenCalled());
    const call = listCall();
    expect(String(call?.[0])).toContain('status=pending');
  });
  it('the dashboard figure "waiting for payment" opens its own orders, in its own period', async () => {
    location.search = '?status=waiting_payment&period=today';
    render(
      <ToastProvider>
        <OrdersPage />
      </ToastProvider>
    );
    await waitFor(() => expect(api.apiGet).toHaveBeenCalled());
    const qs = new URLSearchParams(String(listCall()?.[0]).split('?')[1]);
    expect(qs.get('paymentStatus')).toBe('waiting');
    expect(qs.get('status')).toBeNull();
    // Today on the store's calendar (register 3812), not the machine's.
    const start = storeStartOfDay(storeWallDate());
    expect(new Date(qs.get('startDate')!).getTime()).toBe(start.getTime());
  });
  it('an unknown ?status= value is ignored (all orders)', async () => {
    location.search = '?status=bogus';
    render(
      <ToastProvider>
        <OrdersPage />
      </ToastProvider>
    );
    await waitFor(() => expect(api.apiGet).toHaveBeenCalled());
    const call = listCall();
    expect(String(call?.[0])).not.toContain('status=');
  });
  it('no ?search= leaves the list unfiltered', async () => {
    location.search = '';
    render(
      <ToastProvider>
        <OrdersPage />
      </ToastProvider>
    );
    await waitFor(() => expect(api.apiGet).toHaveBeenCalled());
    const call = listCall();
    const headers = call?.[1];
    expect(JSON.stringify(headers ?? '')).not.toContain('EB-1234');
  });
});
