// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { Suspense } from 'react';
import { useTranslations } from 'next-intl';

let pathname = '/login';
vi.mock('next/navigation', () => ({ usePathname: () => pathname }));

import { AdminIntlProvider } from '../AdminIntlProvider';
import { resetMessageStore } from '../message-store';
import { CORE_NAMESPACES } from '../route-namespaces.generated';

/** A page that prints one text per namespace it needs. */
function Screen({ ns }: { ns: string }) {
  const t = useTranslations(ns);
  return <p data-testid="text">{t('title')}</p>;
}

const core = Object.fromEntries(CORE_NAMESPACES.map(n => [n, { title: `core-${n}` }]));
const seed = {
  ...core,
  nav: { title: 'القائمة' },
  assistant: { title: 'المساعد' },
  attention: { title: 'تنبيه' },
  launchChip: { title: 'x' },
  settings: { title: 'الإعدادات' },
  onboarding: { title: 'ابدأ' },
};

function mountAt(path: string, ns: string) {
  pathname = path;
  return render(
    <Suspense fallback={<p data-testid="wait">wait</p>}>
      <AdminIntlProvider locale="ar" messages={seed}>
        <Screen ns={ns} />
      </AdminIntlProvider>
    </Suspense>
  );
}

beforeEach(() => resetMessageStore());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('AdminIntlProvider', () => {
  it('renders the first page from the texts the server sent, with no request', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    mountAt('/login', 'nav');
    expect(screen.getByTestId('text').textContent).toBe('القائمة');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('a soft navigation to a screen with new namespaces fetches them, keeps the old screen, then shows real texts', async () => {
    let release!: () => void;
    const fetchMock = vi.fn(
      (url: string) =>
        new Promise<Response>(res => {
          // answer with a text for every namespace asked, like the real route does
          const asked = new URL(url, 'https://store.test').searchParams.get('n')!.split(',');
          release = () =>
            res(
              Response.json(
                Object.fromEntries(asked.map(n => [n, { title: n === 'orders' ? 'الطلبات' : n }]))
              )
            );
        })
    );
    vi.stubGlobal('fetch', fetchMock);
    const view = mountAt('/login', 'nav');
    expect(screen.getByTestId('text').textContent).toBe('القائمة');

    pathname = '/stores/s1/orders';
    // The router moves in a transition; the old screen stays while the texts load.
    view.rerender(
      <Suspense fallback={<p data-testid="wait">wait</p>}>
        <AdminIntlProvider locale="ar" messages={seed}>
          <Screen ns="orders" />
        </AdminIntlProvider>
      </Suspense>
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const url = String((fetchMock.mock.calls[0] as unknown[])[0]);
    expect(url).toContain('/api/i18n?l=ar&n=');
    expect(decodeURIComponent(url)).toContain('orders');
    // while loading the screen is NOT rendered (so no raw key can show)
    expect(screen.queryByText('orders.title')).toBeNull();

    await act(async () => {
      release();
    });
    await waitFor(() => expect(screen.getByTestId('text').textContent).toBe('الطلبات'));
  });

  it('a failed fetch loads the target page from the server instead of showing keys', async () => {
    const assign = vi.fn();
    const original = window.location;
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...original, assign },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('offline')))
    );
    try {
      mountAt('/stores/s1/orders', 'orders');
      await waitFor(() => expect(assign).toHaveBeenCalledWith('/stores/s1/orders'));
      expect(screen.queryByText('orders.title')).toBeNull();
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, value: original });
    }
  });
});
