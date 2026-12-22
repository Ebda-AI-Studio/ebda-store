// @vitest-environment jsdom
/** A 90-day chart pushed the answer-engine page about 800 px sideways: every column kept its label's width. */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';

vi.mock('next-intl', () => {
  const t = Object.assign((key: string) => key, { has: () => true });
  return { useTranslations: () => t, useLocale: () => 'en' };
});

import { GscTrendChart } from '../app/stores/[id]/answer-engine/_components/GscTrendChart';
import { chartLabelStep } from './chart-columns';

afterEach(cleanup);

const days = Array.from({ length: 90 }, (_, i) => ({
  date: new Date(Date.UTC(2026, 8, 1 + i)).toISOString().slice(0, 10),
  impressions: 10,
  clicks: 1,
  ctr: 0.1,
  position: 4,
}));

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return sources(path);
    return path.endsWith('.tsx') && !path.endsWith('.test.tsx') ? [path] : [];
  });
}

describe('pure-CSS bar charts', () => {
  it('a 90-day chart labels at most seven columns and lets every column shrink', () => {
    const { container } = render(<GscTrendChart trend={days} />);
    const columns = [...container.querySelectorAll('[data-chart-column]')];
    expect(columns).toHaveLength(90);
    expect(columns.every(c => c.classList.contains('min-w-0'))).toBe(true);
    expect(columns.filter(c => c.textContent !== '').length).toBeLessThanOrEqual(7);
    // Every column reserves the label row, so equal values draw equal bars.
    expect(columns.every(c => c.querySelector('span'))).toBe(true);
    expect(chartLabelStep(1)).toBe(1);
  });

  it('every chart column in the admin has min-w-0', () => {
    const columns = sources(join(__dirname, '..')).flatMap(path =>
      [...readFileSync(path, 'utf8').matchAll(/data-chart-column\s+className="([^"]*)"/g)].map(
        m => ({ path, className: m[1] })
      )
    );
    expect(columns.length).toBeGreaterThanOrEqual(3);
    expect(columns.filter(c => !c.className.split(' ').includes('min-w-0'))).toEqual([]);
  });
});
