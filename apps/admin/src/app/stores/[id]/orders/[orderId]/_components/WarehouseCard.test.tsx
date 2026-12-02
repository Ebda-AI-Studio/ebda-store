// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

let mockLocale = 'en';
vi.mock('next-intl', () => {
  const t = Object.assign((key: string) => key, { has: () => true });
  return { useTranslations: () => t, useLocale: () => mockLocale };
});

import { WarehouseCard } from './WarehouseCard';
import type { OrderDetail } from './types';

const alloc = (orderItemId: string, warehouseCode: string, quantity: number) => ({
  orderItemId,
  productId: 'p1',
  variantId: null,
  warehouseId: `w-${warehouseCode}`,
  warehouseCode,
  quantity,
});
const order = (warehouseAllocations: ReturnType<typeof alloc>[]) =>
  ({
    items: [{ productId: 'p1', productName: 'Widget' }],
    warehouseAllocations,
  }) as unknown as OrderDetail;

afterEach(() => {
  cleanup();
  mockLocale = 'en';
});

const variantOrder = () =>
  ({
    items: [
      {
        id: 'i1',
        productId: 'p1',
        productName: 'Shirt',
        variantName: 'Red',
        variantNameAr: 'أحمر',
      },
      {
        id: 'i2',
        productId: 'p1',
        productName: 'Shirt',
        variantName: 'Blue',
        variantNameAr: 'أزرق',
      },
    ],
    warehouseAllocations: [alloc('i1', 'A', 1), alloc('i2', 'B', 2)],
  }) as unknown as OrderDetail;

describe('WarehouseCard', () => {
  it('names the variant, so two variants of one product are two distinguishable rows', () => {
    render(<WarehouseCard order={variantOrder()} />);
    expect(screen.getByText('Shirt · Red')).toBeTruthy();
    expect(screen.getByText('Shirt · Blue')).toBeTruthy();
  });
  it('keeps the warehouse codes and quantities left-to-right inside an RTL row', () => {
    mockLocale = 'ar';
    render(<WarehouseCard order={variantOrder()} />);
    for (const el of screen.getAllByTestId('warehouse-split'))
      expect(el.getAttribute('dir')).toBe('ltr');
  });
  it('shows the Arabic variant label in the Arabic locale', () => {
    mockLocale = 'ar';
    render(<WarehouseCard order={variantOrder()} />);
    expect(screen.getByText('Shirt · أحمر')).toBeTruthy();
  });
  it('shows one row per line with every warehouse and its quantity when a line is split', () => {
    render(<WarehouseCard order={order([alloc('i1', 'A', 2), alloc('i1', 'B', 1)])} />);
    expect(screen.getAllByTestId('warehouse-split')).toHaveLength(1);
    expect(screen.getByTestId('warehouse-split').textContent).toBe('A x2, B x1');
    expect(screen.getByText('splitHint')).toBeTruthy();
  });
  it('a single-warehouse line has no split hint, and two lines stay two rows', () => {
    render(<WarehouseCard order={order([alloc('i1', 'A', 2), alloc('i2', 'B', 1)])} />);
    expect(screen.getAllByTestId('warehouse-split').map(e => e.textContent)).toEqual([
      'A x2',
      'B x1',
    ]);
    expect(screen.queryByText('splitHint')).toBeNull();
  });
  it('renders nothing without allocations', () => {
    const { container } = render(<WarehouseCard order={order([])} />);
    expect(container.textContent).toBe('');
  });
});
