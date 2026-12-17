// A read that misses its deadline is an ERROR page (retry), never an empty answer shown as the truth.
// Each case runs the real page code with ONE API read that never answers (every other read answers at once), lets the 8 s
// deadline pass, and asserts the page fails with the deadline error. Hanging one read at a time matters: if every read hung,
// a sibling read that still throws would hide a site that had been turned back into "empty". Each case fails when its own
// `nullUnlessDeadline` / `rethrowDeadline` is turned back into "empty".
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const NOT_FOUND = vi.hoisted(() => new Error('NEXT_NOT_FOUND'));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw NOT_FOUND;
  },
  redirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  },
  permanentRedirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  },
  usePathname: () => '/',
  useRouter: () => ({ push() {}, replace() {}, prefetch() {} }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next/headers', () => ({
  headers: async () => ({
    get: (k: string) => (k === 'x-store-domain' || k === 'host' ? 'shop.example' : null),
  }),
  cookies: async () => ({ get: () => undefined }),
}));

import { FetchDeadlineError } from '../../apps/web/src/lib/fetch-deadline';

const store = {
  id: 'store-1',
  slug: 'shop',
  domain: 'shop.example',
  name: 'Shop',
  nameAr: null,
  currency: 'EGP',
  settings: {},
} as never;

const answered = () => ({
  ok: true,
  status: 200,
  headers: new Headers(),
  json: async () => ({
    success: true,
    data: { products: [], categories: [], bundles: [], layout: {}, store: {} },
  }),
});

/** Every read answers at once, except the ones `hangs` names, which never answer. */
function apiWhere(hangs: (u: URL) => boolean) {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string | URL) =>
      hangs(new URL(String(input))) ? new Promise<Response>(() => {}) : Promise.resolve(answered())
    )
  );
}
const path = (u: URL, p: string) => u.pathname.endsWith(p);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Run `page`; resolves to what it did once the 8 s deadline has passed. */
async function outcomeOf(page: () => Promise<unknown>) {
  const outcome = page().then(
    value => ({ rendered: true as const, value }),
    error => ({ rendered: false as const, error: error as Error })
  );
  await vi.advanceTimersByTimeAsync(8_500);
  return outcome;
}
function expectDeadlineError(out: Awaited<ReturnType<typeof outcomeOf>>) {
  expect(out.rendered).toBe(false);
  expect((out as { error: unknown }).error).not.toBe(NOT_FOUND);
  expect((out as { error: unknown }).error).toBeInstanceOf(FetchDeadlineError);
}

describe('a missed deadline is an error page, not an empty answer', () => {
  it('products list: the product read', async () => {
    apiWhere(u => path(u, '/public/products'));
    const { ProductsPageBody } = await import('../../apps/web/src/app/products/ProductsPageBody');
    expectDeadlineError(await outcomeOf(() => ProductsPageBody({ store })));
  });

  it('products list: the category read', async () => {
    apiWhere(u => path(u, '/public/categories'));
    const { ProductsPageBody } = await import('../../apps/web/src/app/products/ProductsPageBody');
    expectDeadlineError(await outcomeOf(() => ProductsPageBody({ store })));
  });

  it('product page', async () => {
    apiWhere(u => path(u, '/public/products/abaya'));
    const { fetchInitialProduct } =
      await import('../../apps/web/src/app/products/[slug]/ProductDetailBody');
    const out = await outcomeOf(() => fetchInitialProduct('abaya', store));
    expect(out.rendered).toBe(false);
    expect((out as { error: unknown }).error).not.toBe(NOT_FOUND);
    expect((out as { error: Error }).error.name).toBe('StoreTemporarilyUnavailableError');
  });

  it('categories', async () => {
    apiWhere(u => path(u, '/public/categories'));
    const { CategoriesPageBody } =
      await import('../../apps/web/src/app/categories/CategoriesPageBody');
    expectDeadlineError(await outcomeOf(() => CategoriesPageBody({ store })));
  });

  it('bundles', async () => {
    apiWhere(u => u.pathname.includes('/bundles'));
    const { BundlesPageBody } = await import('../../apps/web/src/app/bundles/BundlesPageBody');
    expectDeadlineError(await outcomeOf(() => BundlesPageBody({ store })));
  });

  it.each([
    [
      'the featured read',
      (u: URL) => path(u, '/public/products') && u.searchParams.has('featured'),
    ],
    ['the category read', (u: URL) => path(u, '/public/categories')],
    ['the layout read', (u: URL) => path(u, '/layout')],
    [
      'the latest-products fallback read',
      (u: URL) =>
        path(u, '/public/products') &&
        !u.searchParams.has('featured') &&
        u.searchParams.get('limit') === '8' &&
        [...u.searchParams.keys()].length === 1,
    ],
  ])('home main content: %s', async (_name, hangs) => {
    apiWhere(hangs);
    const { HomePageBody } = await import('../../apps/web/src/app/HomePageBody');
    expectDeadlineError(await outcomeOf(() => HomePageBody({ store })));
  });

  it('home: the rows that shape the page wait 8 s then hide, and the render is marked incomplete', async () => {
    apiWhere(
      u =>
        path(u, '/public/products') &&
        /newest|best_seller|on_sale/.test(u.searchParams.get('sort') ?? '')
    );
    const { trackRender, renderWasComplete } = await import('../../apps/web/render-completeness');
    const { HomePageBody } = await import('../../apps/web/src/app/HomePageBody');
    let rendered: Response | null = null;
    const done = trackRender(async () => {
      await HomePageBody({ store });
      rendered = new Response('x');
      return rendered;
    }).then(
      () => 'ok',
      (error: Error) => error
    );
    await vi.advanceTimersByTimeAsync(3_500);
    expect(rendered).toBeNull(); // still waiting: the 3 s limit does not decide a row that shapes the page
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await done).toBe('ok'); // the rows are hidden, the page renders
    expect(renderWasComplete(rendered as unknown as Response)).toBe(false);
  });

  it('order status is never "no such order"', async () => {
    apiWhere(u => u.pathname.includes('/public/order-status/'));
    const { default: OrderStatusPage } = await import('../../apps/web/src/app/o/[token]/page');
    expectDeadlineError(
      await outcomeOf(() => OrderStatusPage({ params: Promise.resolve({ token: 'tok' }) }))
    );
  });
});
