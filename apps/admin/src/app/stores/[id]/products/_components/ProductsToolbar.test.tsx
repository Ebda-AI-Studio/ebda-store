// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

vi.mock('@/i18n/useT', () => ({ useT: () => (k: string) => k }));
vi.mock('next/link', () => ({
  default: ({
    children,
    href,
    className,
  }: {
    children: React.ReactNode;
    href: string;
    className?: string;
  }) => (
    <a href={href} className={className}>
      {children}
    </a>
  ),
}));
vi.mock('@/components/RowActions', () => ({
  RowActions: ({ items }: { items: Array<{ label: string; href?: string }> }) => (
    <ul>
      {items.map(i => (
        <li key={i.label}>
          <a href={i.href}>{i.label}</a>
        </li>
      ))}
    </ul>
  ),
}));

import { ProductsToolbar } from './ProductsToolbar';

afterEach(cleanup);

describe('ProductsToolbar: the way into gold pricing (review of #1472)', () => {
  it('a «Sell gold?» entry always links to the gold settings, so a shop with the gold tab hidden can turn it on', () => {
    render(<ProductsToolbar storeId="s1" listUrl="/stores/s1/products" />);
    expect(screen.getByText('sellGold').closest('a')?.getAttribute('href')).toBe(
      '/stores/s1/gold-rates'
    );
  });
});

describe('ProductsToolbar (IM1)', () => {
  it('shows a visible "import & export" link to /bulk beside "add product", not buried in the menu', () => {
    render(<ProductsToolbar storeId="s1" listUrl="/stores/s1/products" />);
    expect(screen.getByText('importExport').closest('a')?.getAttribute('href')).toBe(
      '/stores/s1/bulk'
    );
    expect(screen.getByText('addProduct').closest('a')?.getAttribute('href')).toContain(
      '/stores/s1/products/new'
    );
  });
});
