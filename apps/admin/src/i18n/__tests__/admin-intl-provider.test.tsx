// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { startTransition, Suspense, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';

let pathname = '/login';
let search = '';
vi.mock('next/navigation', () => ({
  usePathname: () => pathname,
  useSearchParams: () => new URLSearchParams(search),
}));

const sentry = vi.hoisted(() => {
  const processors: Array<(e: Record<string, unknown>) => unknown> = [];
  return {
    processors,
    captureMessage: vi.fn(),
    withScope: (cb: (scope: unknown) => void) =>
      cb({ addEventProcessor: (p: (e: Record<string, unknown>) => unknown) => processors.push(p) }),
  };
});
vi.mock('@sentry/nextjs', () => sentry);

import { AdminIntlProvider } from '../AdminIntlProvider';
import { I18N_VERSION, sameOriginTarget } from '../route-messages';
import { FULL_LOAD_RESET_MS, resetMessageStore } from '../message-store';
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

beforeEach(() => {
  resetMessageStore();
  search = '';
});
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
                Object.fromEntries(asked.map(n => [n, { title: n === 'orders' ? 'الطلبات' : n }])),
                { headers: { 'x-i18n-version': I18N_VERSION } }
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
      // a protocol-relative or backslash path can never become another origin
      expect(sameOriginTarget('//evil.example/x', '')).toBe('/');
      expect(sameOriginTarget('/\\evil.example', '?a=1')).toBe('/?a=1');
      expect(sameOriginTarget('/ok', '?a=1&b=2')).toBe('/ok?a=1&b=2');
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, value: original });
    }
  });

  it('the full page load after a failed fetch keeps the target query string (same-origin path only)', async () => {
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
      search = 'ids=a,b&status=waiting_payment';
      mountAt('/stores/s1/orders/packing-slips', 'orders');
      await waitFor(() =>
        expect(assign).toHaveBeenCalledWith(
          '/stores/s1/orders/packing-slips?ids=a%2Cb&status=waiting_payment'
        )
      );
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, value: original });
    }
  });

  it('a navigation inside a transition keeps the old screen up, with no fallback and no blank page, until the texts arrive', async () => {
    let release!: () => void;
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (url: string) =>
          new Promise<Response>(res => {
            const asked = new URL(url, 'https://store.test').searchParams.get('n')!.split(',');
            release = () =>
              res(
                Response.json(Object.fromEntries(asked.map(n => [n, { title: 'الطلبات' }])), {
                  headers: { 'x-i18n-version': I18N_VERSION },
                })
              );
          })
      )
    );
    const tree = (ns: string) => (
      <Suspense fallback={<p data-testid="wait">wait</p>}>
        <AdminIntlProvider locale="ar" messages={seed}>
          <Screen ns={ns} />
        </AdminIntlProvider>
      </Suspense>
    );
    const view = mountAt('/login', 'nav');
    pathname = '/stores/s1/orders';
    act(() => {
      startTransition(() => view.rerender(tree('orders')));
    });
    await waitFor(() => expect(release).toBeTypeOf('function'));
    // the previous screen is still the one on show: not hidden, no fallback
    expect(screen.getByTestId('text').textContent).toBe('القائمة');
    expect(screen.queryByTestId('wait')).toBeNull();
    await act(async () => {
      release();
    });
    await waitFor(() => expect(screen.getByTestId('text').textContent).toBe('الطلبات'));
  });
});

const answerFor = (url: string) => {
  const asked = new URL(url, 'https://store.test').searchParams.get('n')!.split(',');
  return Response.json(Object.fromEntries(asked.map(n => [n, { title: n }])), {
    headers: { 'x-i18n-version': I18N_VERSION },
  });
};
const tree = (ns: string, extra?: ReactNode) => (
  <Suspense fallback={<p data-testid="wait">wait</p>}>
    <AdminIntlProvider locale="ar" messages={seed}>
      <Screen ns={ns} />
      {extra}
    </AdminIntlProvider>
  </Suspense>
);
function withLocationSpy() {
  const assign = vi.fn();
  const original = window.location;
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...original, assign },
  });
  return {
    assign,
    restore: () =>
      Object.defineProperty(window, 'location', { configurable: true, value: original }),
  };
}

describe('the real /api/i18n route and this client agree', () => {
  it('a soft navigation is served by the real route handler (version header, shape) and shows the real text', async () => {
    const { GET } = await import('../../app/api/i18n/route');
    const real = vi.fn(async (url: string) => GET(new Request(new URL(url, 'https://admin.test'))));
    vi.stubGlobal('fetch', real);
    const spy = withLocationSpy();
    try {
      mountAt('/stores/s1/billing', 'billing');
      await waitFor(() => expect(screen.getByTestId('text').textContent).toBe('الفوترة'));
      expect(real).toHaveBeenCalled();
      expect(spy.assign).not.toHaveBeenCalled(); // the real answer was accepted, no full load
    } finally {
      spy.restore();
    }
  });
});

describe('a failed fetch for a navigation the merchant left', () => {
  it('does nothing: the tab is not loaded to a page they are no longer going to', async () => {
    const spy = withLocationSpy();
    let fail!: () => void;
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () => new Promise<Response>((_, rej) => (fail = () => rej(new Error('slow, then gone'))))
      )
    );
    try {
      const view = mountAt('/login', 'nav');
      pathname = '/stores/s1/orders';
      view.rerender(tree('orders')); // clicked Orders: texts requested, not here yet
      await waitFor(() => expect(fail).toBeTypeOf('function'));
      pathname = '/login';
      view.rerender(tree('nav')); // went to a screen whose texts are already loaded
      await act(async () => {
        fail();
      });
      await new Promise(r => setTimeout(r, 20));
      expect(spy.assign).not.toHaveBeenCalled();
    } finally {
      spy.restore();
    }
  });

  it('still loads the page when it is the one they are waiting for', async () => {
    const spy = withLocationSpy();
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('offline')))
    );
    try {
      mountAt('/stores/s1/orders', 'orders');
      await waitFor(() => expect(spy.assign).toHaveBeenCalledWith('/stores/s1/orders'));
    } finally {
      spy.restore();
    }
  });

  it('starts at most ONE automatic page load per failed address (a slow load is never restarted)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const spy = withLocationSpy();
    const fetchMock = vi.fn().mockRejectedValue(new Error('version mismatch'));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const view = mountAt('/login', 'nav');
      pathname = '/stores/s1/orders';
      view.rerender(tree('orders'));
      await waitFor(() => expect(spy.assign).toHaveBeenCalledTimes(1));
      // the load is slow: the flag reset passes and the suspended tree renders again, the fetch fails again
      await act(async () => {
        await vi.advanceTimersByTimeAsync(FULL_LOAD_RESET_MS + 100);
      });
      view.rerender(tree('orders'));
      await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(1));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
      expect(spy.assign).toHaveBeenCalledTimes(1);
    } finally {
      spy.restore();
      vi.useRealTimers();
    }
  });

  it('Stay, the same address fails again, then Customers opens: a refused second load does not block other links', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const spy = withLocationSpy();
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new Error('offline'))
      .mockImplementation(async (url: string) => answerFor(url));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const view = mountAt('/login', 'nav');
      pathname = '/stores/s1/orders';
      view.rerender(tree('orders'));
      await waitFor(() => expect(spy.assign).toHaveBeenCalledTimes(1)); // "Stay": the page is still here
      await act(async () => {
        await vi.advanceTimersByTimeAsync(FULL_LOAD_RESET_MS + 100);
      });
      view.rerender(tree('orders')); // Orders again: fails again, and no second load is started
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(200);
      });
      expect(spy.assign).toHaveBeenCalledTimes(1);
      // Customers right away (inside the 3 s): its texts load, nothing waits on a load that never started
      pathname = '/stores/s1/customers';
      view.rerender(tree('customers'));
      await waitFor(() => expect(screen.getByTestId('text').textContent).toBe('customers'));
    } finally {
      spy.restore();
      vi.useRealTimers();
    }
  });

  it('Stay, then Customers is clicked inside the 3 s: it opens by itself when the flag clears, with no other click', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const spy = withLocationSpy();
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockImplementation(async (url: string) => answerFor(url));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const view = mountAt('/login', 'nav');
      pathname = '/stores/s1/orders';
      view.rerender(tree('orders'));
      await waitFor(() => expect(spy.assign).toHaveBeenCalledTimes(1)); // "Stay": the page is still here
      pathname = '/stores/s1/customers';
      view.rerender(tree('customers')); // clicked while the flag is set: waits
      expect(screen.queryByTestId('text')?.textContent).not.toBe('customers');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(FULL_LOAD_RESET_MS + 100); // nobody clicks anything else
      });
      await waitFor(() => expect(screen.getByTestId('text').textContent).toBe('customers'));
    } finally {
      spy.restore();
      vi.useRealTimers();
    }
  });

  it('Back (pageshow): the page is shown again, so a failed address may start its one load again', async () => {
    const spy = withLocationSpy();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('version mismatch')));
    try {
      const view = mountAt('/login', 'nav');
      pathname = '/stores/s1/orders';
      view.rerender(tree('orders'));
      await waitFor(() => expect(spy.assign).toHaveBeenCalledTimes(1));
      window.dispatchEvent(new Event('pageshow')); // restored from the back/forward cache
      view.rerender(tree('orders'));
      await waitFor(() => expect(spy.assign).toHaveBeenCalledTimes(2));
    } finally {
      spy.restore();
    }
  });

  it('after the merchant chose Stay on the leave prompt, the next navigation fetches again (links are not dead)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const spy = withLocationSpy();
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockImplementation(async (url: string) => answerFor(url));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const view = mountAt('/login', 'nav');
      pathname = '/stores/s1/orders';
      view.rerender(tree('orders'));
      await waitFor(() => expect(spy.assign).toHaveBeenCalledTimes(1));
      // "Stay": the page is still here, the flag must not outlive the leave attempt
      await act(async () => {
        await vi.advanceTimersByTimeAsync(FULL_LOAD_RESET_MS + 100);
      });
      pathname = '/stores/s1/customers';
      view.rerender(tree('customers'));
      // (the pending Orders transition asks again when the flag clears: one more request than the Customers one)
      await waitFor(() => expect(screen.getByTestId('text').textContent).toBe('customers'));
      expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2);
    } finally {
      spy.restore();
      vi.useRealTimers();
    }
  });
});

describe('texts are fetched when the merchant shows intent to open a link', () => {
  /* eslint-disable @next/next/no-html-link-for-pages -- plain anchors: the test is about the browser events on a link */
  const links = (
    <>
      <a data-testid="orders" href="/stores/s1/orders">
        orders
      </a>
      <a data-testid="customers" href="/stores/s1/customers">
        customers
      </a>
      <a data-testid="login" href="/login">
        login
      </a>
      <a data-testid="ext" href="https://evil.example/stores/s1/orders">
        external
      </a>
      <a data-testid="blank" href="/stores/s1/orders" target="_blank">
        blank
      </a>
      <a data-testid="download" href="/stores/s1/orders" download>
        download
      </a>
    </>
  );
  const okFetch = () => vi.fn(async (url: string) => answerFor(url));
  afterEach(() => {
    delete (navigator as unknown as Record<string, unknown>).connection;
  });
  const mountWithLinks = () => {
    pathname = '/login';
    return render(tree('nav', links));
  };

  it.each([
    ['hover', (el: Element) => fireEvent.mouseOver(el)],
    ['focus', (el: Element) => fireEvent.focusIn(el)],
    ['touch start', (el: Element) => fireEvent.touchStart(el)],
  ])('%s: one request for the area, then the screen opens with no wait', async (_n, intent) => {
    const fetchMock = okFetch();
    vi.stubGlobal('fetch', fetchMock);
    const view = mountWithLinks();
    intent(screen.getByTestId('orders'));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(decodeURIComponent(String(fetchMock.mock.calls[0]![0]))).toContain('orders');
    // the same intent again (moving over the link, a second tap): nothing more
    intent(screen.getByTestId('orders'));
    fireEvent.mouseOver(screen.getByTestId('orders'));
    await new Promise(r => setTimeout(r, 20));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // the navigation itself: texts are there, so no wait and no request
    pathname = '/stores/s1/orders';
    view.rerender(tree('orders', links));
    expect(screen.queryByTestId('wait')).toBeNull();
    expect(screen.getByTestId('text').textContent).toBe('orders');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('the language is part of the prefetch key: after a language switch the area is fetched again', async () => {
    const fetchMock = okFetch();
    vi.stubGlobal('fetch', fetchMock);
    const { prefetchNamespaces } = await import('../message-store');
    prefetchNamespaces('/stores/[id]/orders', 'ar', ['orders'], I18N_VERSION);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await new Promise(r => setTimeout(r, 20));
    prefetchNamespaces('/stores/[id]/orders', 'en', ['orders'], I18N_VERSION);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    prefetchNamespaces('/stores/[id]/orders', 'ar', ['orders'], I18N_VERSION); // loaded: nothing
    await new Promise(r => setTimeout(r, 20));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('asks for nothing that is already loaded, nothing off this site, and nothing for a new tab or a download', async () => {
    const fetchMock = okFetch();
    vi.stubGlobal('fetch', fetchMock);
    mountWithLinks();
    for (const id of ['login', 'ext', 'blank', 'download']) {
      fireEvent.mouseOver(screen.getByTestId(id));
      fireEvent.focusIn(screen.getByTestId(id));
      fireEvent.touchStart(screen.getByTestId(id));
    }
    await new Promise(r => setTimeout(r, 20));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['Save-Data is on', { saveData: true }],
    ['the connection is 2g', { effectiveType: '2g' }],
    ['the connection is slow-2g', { effectiveType: 'slow-2g' }],
    ['the connection is 3g', { effectiveType: '3g' }],
    ['the connection is cellular', { type: 'cellular' }],
  ])('adds no load when %s', async (_n, connection) => {
    Object.defineProperty(navigator, 'connection', { configurable: true, value: connection });
    const fetchMock = okFetch();
    vi.stubGlobal('fetch', fetchMock);
    mountWithLinks();
    fireEvent.mouseOver(screen.getByTestId('orders'));
    fireEvent.focusIn(screen.getByTestId('orders'));
    fireEvent.touchStart(screen.getByTestId('orders'));
    await new Promise(r => setTimeout(r, 20));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('only one request at a time: an intent for a second area while one runs is dropped (not queued)', async () => {
    let release!: () => void;
    const fetchMock = vi.fn(
      (url: string) => new Promise<Response>(res => (release = () => res(answerFor(url))))
    );
    vi.stubGlobal('fetch', fetchMock);
    mountWithLinks();
    fireEvent.mouseOver(screen.getByTestId('orders'));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    fireEvent.mouseOver(screen.getByTestId('customers'));
    await new Promise(r => setTimeout(r, 20));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      release();
    });
  });

  it('a failed prefetch is silent: no page load, and the real navigation then asks for itself', async () => {
    const spy = withLocationSpy();
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockImplementation(async (url: string) => answerFor(url));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const view = mountWithLinks();
      fireEvent.mouseOver(screen.getByTestId('orders'));
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      await new Promise(r => setTimeout(r, 20));
      expect(spy.assign).not.toHaveBeenCalled();
      pathname = '/stores/s1/orders';
      view.rerender(tree('orders', links));
      await waitFor(() => expect(screen.getByTestId('text').textContent).toBe('orders'));
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(spy.assign).not.toHaveBeenCalled();
    } finally {
      spy.restore();
    }
  });
});

describe('a missing text is reported', () => {
  it('once per namespace, with the namespace only (never the key path or any text)', async () => {
    sentry.captureMessage.mockClear();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    pathname = '/login';
    const view = mountAt('/login', 'ghostArea');
    expect(sentry.captureMessage).toHaveBeenCalledTimes(1);
    const [message] = sentry.captureMessage.mock.calls[0]!;
    expect(String(message)).toContain('ghostArea');
    expect(String(message)).not.toContain('title');
    view.rerender(tree('ghostArea'));
    expect(sentry.captureMessage).toHaveBeenCalledTimes(1);
    view.rerender(tree('anotherGhost'));
    expect(sentry.captureMessage).toHaveBeenCalledTimes(2);
  });

  it('the event carries no page URL, query, headers or breadcrumbs', () => {
    expect(sentry.processors.length).toBeGreaterThan(0);
    const event = {
      message: 'admin i18n: missing text in namespace x',
      request: {
        url: 'https://admin.example/stores/s1/orders?token=abc',
        headers: { cookie: 'a' },
      },
      breadcrumbs: [{ message: 'click' }],
      transaction: '/stores/store-123/orders',
    };
    const out = sentry.processors.reduce<Record<string, unknown>>(
      (e, p) => p(e) as Record<string, unknown>,
      event
    ) as Record<string, unknown>;
    expect(out.request).toBeUndefined();
    expect(out.breadcrumbs).toBeUndefined();
    expect(out.transaction).toBeUndefined(); // the route path, which carries a store id
    expect(JSON.stringify(out)).not.toContain('token=abc');
    expect(JSON.stringify(out)).not.toContain('store-123');
    expect(out.message).toContain('namespace x');
  });

  // the console line outside production, the quiet console in production and the production message shape are tested in
  // missing-report-production.test.ts against the real production files of use-intl
});
