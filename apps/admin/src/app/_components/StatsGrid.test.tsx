// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

vi.mock('@/i18n/useT', () => ({ useT: () => (key: string) => key }));

import { StatsGrid } from './StatsGrid';

afterEach(cleanup);

describe('StatsGrid', () => {
  it('gives each figure the full card width, four across only from xl', () => {
    render(
      <StatsGrid stats={{ stores: 1, users: 2, orders: 3, revenue: 812000000 }} isLoading={false} />
    );
    const values = screen.getAllByTestId('stat-value');
    expect(values).toHaveLength(4);
    for (const value of values) {
      // a sibling of the icon row, not squeezed beside the icon
      expect(value.parentElement?.className).toContain('force-stat-card');
    }
    const grid = values[0]!.parentElement!.parentElement!;
    expect(grid.className).toContain('xl:grid-cols-4');
    expect(grid.className).not.toContain('lg:grid-cols-4');
    // at 1280 a card has 187px: "EGP 8,120,000" needs about 195px at the large size
    expect(values[3]!.className).toContain('xl:text-xl');
  });

  it('loads in the same columns as the figures, so the page does not jump', () => {
    const { container } = render(<StatsGrid stats={null} isLoading />);
    expect((container.firstElementChild as HTMLElement).className).toContain('xl:grid-cols-4');
  });
});
