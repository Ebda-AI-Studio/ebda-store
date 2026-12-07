// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

const locale = vi.hoisted(() => ({ value: 'en' }));
vi.mock('next-intl', () => {
  const t = Object.assign(
    (key: string, v?: Record<string, unknown>) => (v ? `${key}:${JSON.stringify(v)}` : key),
    { has: () => true }
  );
  return { useTranslations: () => t, useLocale: () => locale.value };
});

import { CardRows, SCROLL_FROM, show } from './CardRows';

afterEach(() => {
  cleanup();
  locale.value = 'en';
});

const row = (i: number, after: unknown = String(100 + i)) => ({
  label: { ar: `منتج ${i}`, en: `Product ${i}` },
  before: '100',
  after,
});

describe('CardRows shows every row and every character that will be written', () => {
  it('renders ALL rows of a long card (no "and N more"), inside a box that scrolls and says how many rows it has', () => {
    const rows = Array.from({ length: 50 }, (_, i) => row(i + 1));
    render(<CardRows rows={rows} />);
    expect(
      screen.getAllByRole('listitem').filter(li => li.textContent?.includes('Product '))
    ).toHaveLength(50);
    for (let i = 1; i <= 50; i++)
      expect(screen.getByText(`${100 + i}`, { selector: 'span' })).toBeTruthy();
    expect(screen.getByTestId('card-rows-count').textContent).toContain('"count":50');
    const box = screen.getByLabelText(/card\.rowsCount/);
    expect(box.className).toContain('overflow-y-auto');
    expect(box.getAttribute('tabindex')).toBe('0');
  });

  it('a short card is a plain list without the scroll box', () => {
    render(<CardRows rows={Array.from({ length: SCROLL_FROM - 1 }, (_, i) => row(i + 1))} />);
    expect(screen.queryByTestId('card-rows-count')).toBeNull();
  });

  it('a long value is shown whole, never cut at 300 characters', () => {
    const long = 'x'.repeat(2000);
    expect(show(long)).toBe(long);
    expect(show({ list: 'y'.repeat(900) }).length).toBeGreaterThan(900);
  });

  it('a value that carries both languages is shown in the language of the screen', () => {
    const v = { ar: 'مش متاح', en: 'Not available' };
    expect(show(v, 'en')).toBe('Not available');
    expect(show(v, 'ar')).toBe('مش متاح');
    locale.value = 'ar';
    render(<CardRows rows={[row(1, v)]} />);
    expect(screen.getByText('مش متاح')).toBeTruthy();
  });
});
