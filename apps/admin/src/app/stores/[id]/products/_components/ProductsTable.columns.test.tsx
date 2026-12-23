// @vitest-environment jsdom
/** A column that is empty on every row of the page is hidden; one filled row brings it back. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

vi.mock('@/i18n/useT', () => ({ useT: () => (k: string) => k }));
vi.mock('next-intl', () => ({ useLocale: () => 'en', useTranslations: () => (k: string) => k }));
vi.mock('@/components/RowActions', () => ({ RowActions: () => null }));
vi.mock('@/components/mobile/DataTable', () => ({
  DataTable: ({ columns }: { columns: Array<{ header: string; className?: string }> }) => (
    <ul>
      {columns.map((c, i) => (
        <li key={i} data-class={c.className ?? ''}>
          {c.header}
        </li>
      ))}
    </ul>
  ),
}));

import { ProductsTable } from './ProductsTable';
import type { Product } from './types';

afterEach(cleanup);

const product = (over: Partial<Product>) =>
  ({ id: 'p1', name: 'Lamp', slug: 'lamp', price: 1000, inventory: 1, ...over }) as Product;

function show(products: Product[]) {
  render(
    <ProductsTable
      storeId="s1"
      listUrl="/stores/s1/products"
      products={products}
      loading={false}
      hasActiveFilters={false}
      onRequestDelete={() => {}}
      selectedIds={new Set()}
      onToggleSelect={() => {}}
      onToggleSelectAll={() => {}}
    />
  );
}

describe('STORE-QA-12 ProductsTable columns (empty SKU and profit columns are hidden)', () => {
  it('hides SKU and profit while no product on the page has one', () => {
    show([product({}), product({ id: 'p2', sku: '' })]);
    expect(screen.queryByText('table.sku')).toBeNull();
    expect(screen.queryByText('table.profit')).toBeNull();
    expect(screen.getByText('table.price')).toBeTruthy();
  });

  it('shows them as soon as one product has a value, a zero cost included', () => {
    show([product({}), product({ id: 'p2', sku: 'L-1', costPrice: 0 })]);
    expect(screen.getByText('table.sku')).toBeTruthy();
    expect(screen.getByText('table.profit')).toBeTruthy();
  });

  it('keeps every column at every width: none is hidden by a class', () => {
    show([product({ sku: 'L-1', costPrice: 0 })]);
    const cells = screen.getAllByRole('listitem');
    expect(cells.map(c => c.textContent)).toEqual([
      '',
      'table.product',
      'table.sku',
      'table.price',
      'table.profit',
      'table.inventory',
      'table.status',
      'table.actions',
    ]);
    expect(cells.filter(c => /hidden/.test(c.getAttribute('data-class') ?? ''))).toEqual([]);
  });
});
