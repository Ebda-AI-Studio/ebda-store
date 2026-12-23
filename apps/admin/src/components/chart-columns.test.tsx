// @vitest-environment jsdom
/** A 90-day chart pushed the answer-engine page about 2800 px sideways: every column kept its label's width. */
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';

vi.mock('next-intl', () => {
  const t = Object.assign((key: string) => key, { has: () => true });
  return { useTranslations: () => t, useLocale: () => 'en' };
});

import { SimpleBarChart } from '../app/stores/[id]/analytics/_components/RevenueChart';
import { GscTrendChart } from '../app/stores/[id]/answer-engine/_components/GscTrendChart';
import { TrendChart } from '../app/stores/[id]/answer-engine/_components/TrendChart';
import { chartTicks } from './chart-columns';

afterEach(cleanup);

const days = Array.from({ length: 90 }, (_, i) =>
  new Date(Date.UTC(2026, 8, 1 + i)).toISOString().slice(0, 10)
);

const charts: Array<[string, ReactElement]> = [
  [
    'search impressions',
    <GscTrendChart
      key="gsc"
      trend={days.map(date => ({ date, impressions: 10, clicks: 1, ctr: 0.1, position: 4 }))}
    />,
  ],
  [
    'citations',
    <TrendChart
      key="citations"
      trend={days.map(weekStart => ({ weekStart, totalChecks: 8, citedCount: 2, citedRate: 0.25 }))}
    />,
  ],
  [
    'sales',
    <SimpleBarChart
      key="sales"
      data={days.map(date => ({ date, revenue: 100, orders: 1 }))}
      dataKey="revenue"
      granularity="day"
      label="revenue"
      maxLabel="max"
    />,
  ],
];

describe('pure-CSS bar charts', () => {
  it.each(charts)(
    '%s: a 90-point chart shrinks every column and puts three level dates under the bars',
    (_name, chart) => {
      const { container } = render(chart);
      const columns = [...container.querySelectorAll('[data-chart-column]')];
      expect(columns).toHaveLength(90);
      expect(columns.every(c => c.classList.contains('min-w-0'))).toBe(true);
      // No date inside a column: a label there is drawn over its bar.
      expect(columns.every(c => c.textContent === '')).toBe(true);
      const axis = container.querySelector('[data-chart-axis]');
      expect(axis?.previousElementSibling).toBe(columns[0].parentElement);
      expect(axis?.children).toHaveLength(3);
      expect(container.innerHTML).not.toContain('rotate');
    }
  );

  it('dates the first, middle and last point, or every point of a shorter chart', () => {
    expect([0, 1, 2, 3, 90].map(chartTicks)).toEqual([[], [0], [0, 1], [0, 1, 2], [0, 45, 89]]);
  });
});
