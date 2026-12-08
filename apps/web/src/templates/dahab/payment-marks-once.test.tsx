import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

// PAYMENT-LOGOS-ONCE-1: on a Dahab cart the ways to pay show once (the cart's own row), not again
// in the order summary and not again in the footer.
let pathname = '/cart';
vi.mock('next/navigation', () => ({ usePathname: () => pathname }));
vi.mock('../../hooks/useStorePaymentConfig', () => ({
  useStorePaymentConfig: () => ({ methods: { paymob: [{ code: 'card' }] } }),
}));
vi.mock('../../contexts/LanguageContext', () => ({
  useLanguage: () => ({ isRtl: false, language: 'en', t: (en: string) => en }),
  translations: { Branches: 'Branches' } as Record<string, string>,
}));
vi.mock('../../contexts/StoreContext', () => ({
  useStore: () => ({
    store: { id: 's1', name: 'Test Store', slug: 'x', theme: {} },
    isLoading: false,
  }),
}));
vi.mock('next/image', () => ({
  __esModule: true,
  default: ({ src, alt }: { src: string; alt?: string }) =>
    React.createElement('img', { src, alt }),
}));
vi.mock('next/link', () => ({
  __esModule: true,
  default: ({
    href,
    children,
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    prefetch: _p,
  }: React.PropsWithChildren<{ href: string; prefetch?: boolean }>) =>
    React.createElement('a', { href }, children),
}));
vi.mock('../../lib/api', () => ({ api: { subscribeNewsletter: vi.fn() } }));
vi.mock('../shared/useOrderSummaryBase', () => ({
  useOrderSummaryBase: () => ({
    isRtl: false,
    ctaText: 'Checkout',
    labelColorStyle: {},
    totalColorStyle: {},
    taxLabel: 'Tax',
    fmt: (n: number) => String(n),
  }),
}));
vi.mock('../../hooks/useLocalePrice', () => ({ useLocalePrice: () => (n: number) => String(n) }));

const { TEMPLATE_IDS, getTemplateComponents } = await import('../index');

const WAYS = 'aria-label="Ways to pay"';
const count = (html: string) => html.split(WAYS).length - 1;

// The page's OWN row: the cart draws its "we accept" row, the checkout draws the payment choice.
const OWN_ROW: Record<string, number> = { '/cart': 1, '/checkout': 1, '/products/x': 0, '/': 0 };

async function drawn(id: (typeof TEMPLATE_IDS)[number], path: string) {
  pathname = path;
  const { Footer, OrderSummary } = await getTemplateComponents(id);
  const footer = renderToStaticMarkup(
    React.createElement(
      Footer as never,
      {
        branding: { name: 'Test Store' },
        contact: {},
        socials: {},
        navigation: [],
      } as never
    )
  );
  const summary =
    path === '/cart'
      ? renderToStaticMarkup(
          React.createElement(OrderSummary as never, { subtotal: 100, total: 100 } as never)
        )
      : '';
  return count(footer) + count(summary);
}

describe('payment marks appear at most once on a shopper page, in every theme', () => {
  it('the registry lists the themes', () => {
    expect(TEMPLATE_IDS.length).toBeGreaterThanOrEqual(5);
  });

  for (const id of TEMPLATE_IDS) {
    for (const prefix of ['', '/ar', '/s/my-shop/en']) {
      for (const [page, own] of Object.entries(OWN_ROW)) {
        const path = prefix + (page === '/' ? '' : page) || '/';
        it(`${id} ${path}: automatic rows + the page's own row <= 1`, async () => {
          expect((await drawn(id, path)) + own).toBeLessThanOrEqual(1);
        });
      }
    }
  }

  it('dahab keeps its footer marks where the page has none', async () => {
    expect(await drawn('dahab', '/')).toBe(1);
    expect(await drawn('dahab', '/ar/products/cart-cover')).toBe(1);
  });
});
