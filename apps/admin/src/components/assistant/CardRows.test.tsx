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

import { CardRows, show } from './CardRows';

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
  it('renders ALL rows of a long card (no "and N more") and says how many rows it has', () => {
    const rows = Array.from({ length: 50 }, (_, i) => row(i + 1));
    render(<CardRows rows={rows} />);
    expect(
      screen.getAllByRole('listitem').filter(li => li.textContent?.includes('Product '))
    ).toHaveLength(50);
    for (let i = 1; i <= 50; i++)
      expect(screen.getByText(`${100 + i}`, { selector: 'span' })).toBeTruthy();
    expect(screen.getByTestId('card-rows-count').textContent).toContain('"count":50');
  });

  it('nothing inside a card scrolls or is cut: the chat is the one scroll area', () => {
    const product = { kind: 'product', id: 'p', name: 'n'.repeat(900) };
    const rows = Array.from({ length: 50 }, (_, i) => row(i + 1, 'x'.repeat(3000)));
    const { container } = render(<CardRows rows={[{ ...row(0), after: product }, ...rows]} />);
    const boxed = [...container.querySelectorAll('*')].filter(e =>
      /overflow-|max-h-|line-clamp|truncate/.test(e.getAttribute('class') ?? '')
    );
    expect(boxed).toEqual([]);
  });

  it('a short old value is struck through; a long old text stays readable', () => {
    render(
      <CardRows
        rows={[
          { ...row(1), before: 'old' },
          { ...row(2), before: 'w '.repeat(200) },
        ]}
      />
    );
    expect(screen.getByText('old').className).toContain('line-through');
    expect(screen.getByText(/^(w ){5}/).className).not.toContain('line-through');
  });

  it('a short card has no count', () => {
    render(<CardRows rows={Array.from({ length: 11 }, (_, i) => row(i + 1))} />);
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
