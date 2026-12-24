// @vitest-environment jsdom
/** The products list says how many variants a product has, and "low stock" is the number the merchant set for it. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';

vi.mock('@/i18n/useT', () => ({
  // like next-intl's translator, it has `has` (the status badge asks it)
  useT: () =>
    Object.assign(
      (key: string, p?: Record<string, unknown>) => (p?.count ? `${key} ${p.count}` : key),
      { has: () => true }
    ),
}));
vi.mock('next-intl', () => ({ useLocale: () => 'en', useTranslations: () => (k: string) => k }));
vi.mock('@/components/RowActions', () => ({ RowActions: () => null }));
vi.mock('@/components/mobile/DataTable', () => ({
  DataTable: <T,>({
    columns,
    rows,
  }: {
    columns: Array<{ cell: (row: T) => ReactNode }>;
    rows: T[];
  }) => (
    <div>
      {rows.map((row, r) => (
        <div key={r}>
          {columns.map((c, i) => (
            <div key={i}>{c.cell(row)}</div>
          ))}
        </div>
      ))}
    </div>
  ),
}));

import { ProductsTable } from './ProductsTable';
import type { Product } from './types';

afterEach(cleanup);

function show(over: Partial<Product>) {
  const product = {
    id: 'p1',
    name: 'Lamp',
    sku: null,
    price: 1000,
    inventory: 25,
    status: 'active',
    images: [],
    hasVariants: false,
    ...over,
  } as Product;
  render(
    <ProductsTable
      storeId="s1"
      listUrl="/stores/s1/products"
      products={[product]}
      loading={false}
      hasActiveFilters={false}
      onRequestDelete={() => {}}
      selectedIds={new Set()}
      onToggleSelect={() => {}}
      onToggleSelectAll={() => {}}
    />
  );
}

describe('ProductsTable stock facts', () => {
  it('names the number of variants', () => {
    show({ hasVariants: true, variantCount: 3 });
    expect(screen.getByText('table.variantCount 3')).toBeTruthy();
  });

  it("colours stock as low at the product's own threshold", () => {
    show({ inventory: 25, lowStockThreshold: 30 });
    expect(screen.getByText('25').className).toContain('text-warning-ink');
  });

  it('does not call it low above that threshold', () => {
    show({ inventory: 8, lowStockThreshold: 2 });
    expect(screen.getByText('8').className).toContain('text-success-ink');
  });
});
