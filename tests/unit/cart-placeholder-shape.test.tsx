/**
 * The cart placeholder must be the same box as the loaded summary, row for row.
 *
 * `/cart` cannot know a shopper's cart on the server, so it paints `CartSkeleton` until the cart
 * hydrates. The fix is only worth anything if the placeholder's summary carries exactly the rows the
 * loaded summary will carry: one row too few and the page moves when the cart lands (which is the CLS
 * this exists to remove), one too many and it moves back. Three review rounds went by on prose alone,
 * so this pins the shape.
 *
 * `react-dom/server` markup, not jsdom (this repo has no DOM environment - see
 * order-summary-tax-render.test.tsx). The summary's rows are counted by the classes its rows carry;
 * the placeholder's carry `data-skel-row`.
 */
import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('../../apps/web/src/contexts/StoreContext', () => ({
  useStore: () => ({ store: { theme: {} } }),
}));

vi.mock('../../apps/web/src/contexts/LanguageContext', () => ({
  useLanguage: () => ({
    language: 'en',
    isRtl: false,
    t: (en: string) => en,
    setLanguage: () => {},
  }),
  translations: {} as Record<string, string>,
}));

vi.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: React.PropsWithChildren<{ href: string }>) =>
    React.createElement('a', { href, ...rest }, children),
}));

const { default: BaseOrderSummary } =
  await import('../../apps/web/src/templates/base/OrderSummary');
const { default: DahabOrderSummary } =
  await import('../../apps/web/src/templates/dahab/OrderSummary');
const { CartSkeleton } = await import('../../apps/web/src/app/cart/CartSkeleton');

/** Rows in the loaded summary: base's rows are items-center, Dahab's are items-baseline (total included). */
function summaryRows(html: string): number {
  const plain = (html.match(/items-center justify-between/g) ?? []).length;
  const baseline = (html.match(/items-baseline justify-between/g) ?? []).length;
  return plain + baseline;
}

/** Rows in the placeholder. */
function skeletonRows(html: string): number {
  return (html.match(/data-skel-row="/g) ?? []).length;
}

const THEMES = [
  ['base', BaseOrderSummary],
  ['dahab', DahabOrderSummary],
] as const;

type Summary = (typeof THEMES)[number][1];

function renderSummary(Card: Summary, props: Record<string, unknown>): string {
  return renderToStaticMarkup(
    React.createElement(Card as never, { subtotal: 20000, total: 20000, ...props } as never)
  );
}

function renderSkeleton(dahab: boolean, props: Record<string, unknown>): string {
  return renderToStaticMarkup(
    React.createElement(CartSkeleton as never, { dahab, ...props } as never)
  );
}

describe.each(THEMES)('%s cart placeholder — same rows as the loaded summary', (_name, Card) => {
  const dahab = _name === 'dahab';

  it('no VAT: the placeholder carries the rows the summary carries', () => {
    const summary = renderSummary(Card, { tax: 0, taxRatePercent: 0 });
    const skeleton = renderSkeleton(dahab, { taxRow: false, taxNote: false });
    expect(skeletonRows(skeleton)).toBe(summaryRows(summary));
    expect(summary).not.toMatch(/Incl\./);
  });

  it('VAT added on top: the pending row is reserved, so the count still matches', () => {
    const summary = renderSummary(Card, { tax: 1000, taxRatePercent: 5 });
    const skeleton = renderSkeleton(dahab, { taxRow: true, taxNote: false });
    expect(skeletonRows(skeleton)).toBe(summaryRows(summary));
  });

  it('VAT pending (no amount yet) reserves the same row as the answer will fill', () => {
    const pending = renderSummary(Card, { tax: 0, taxPending: true, taxRatePercent: 5 });
    const answered = renderSummary(Card, { tax: 1000, taxRatePercent: 5 });
    expect(summaryRows(pending)).toBe(summaryRows(answered));
  });

  it('VAT included in the price: a note, not a row, and the placeholder reserves the note', () => {
    const summary = renderSummary(Card, { tax: 1000, taxRatePercent: 5, taxIncludedInPrice: true });
    const skeleton = renderSkeleton(dahab, { taxRow: false, taxNote: true });
    expect(skeletonRows(skeleton)).toBe(summaryRows(summary));
    expect(summary).toMatch(/Incl\./);
    expect(skeleton).toMatch(/data-skel-note="vat-included"/);
  });

  it('a coupon block is reserved when the shop has coupons', () => {
    const withCoupon = renderSkeleton(dahab, { coupons: true });
    const without = renderSkeleton(dahab, { coupons: false });
    expect(withCoupon).toMatch(/h-11 min-w-0 flex-1/);
    expect(without).not.toMatch(/h-11 min-w-0 flex-1/);
  });
});

describe('cart placeholder — the heading block sits where the page draws it', () => {
  it('the heading is a sibling above the grid, not inside the items column', () => {
    const html = renderSkeleton(false, {});
    const heading = html.indexOf('h-9 w-48');
    const grid = html.indexOf('lg:grid lg:grid-cols-12');
    expect(heading).toBeGreaterThan(-1);
    expect(grid).toBeGreaterThan(heading);
    // The heading block closes before the grid opens: no wrapping column around it.
    expect(html.slice(heading, grid)).not.toMatch(/lg:col-span-8/);
  });
});
